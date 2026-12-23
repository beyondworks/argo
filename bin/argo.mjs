#!/usr/bin/env node
// argo — Argo를 터미널·서버에서 쓰는 입구(앱과 같은 코어 src/*.mjs, Next 없이). 유건 결정 2026-09-29:
//   argo                 대화 화면 — 심볼·버전 머리 뒤 바로 크루와 대화, 나머지는 /명령(Claude Code 터미널처럼, 유건 결정 2026-09-30).
//                        나가기는 /quit·exit만. Ctrl+C는 답하는 중이면 그 턴만 멈추고, 입력 중이면 줄을 지운다.
//   argo run             상주 — 메신저·루틴·쪽지·동기화(앱의 서버 기동 순서 instrumentation-node.mjs 그대로). 실행 담당 우선
//                        --standby = 예비(다른 기기가 담당하지 않을 때만 맡는 서버 — 맥 우선·VPS 예비), --no-prefer = 일반(먼저 잡은 기기가 맡는다)
//   argo chat <크루> [지시] 한 번 실행(지시가 없으면 이어서 대화)
//   argo login | status | browser | service install [--standby|--no-prefer]|uninstall|status
//   argo agents · agent <크루> [rule add <규칙>|rule remove <번호>] · fire <크루> [--yes]   에이전트 목록·카드·규칙·해고(src/cli/agents.mjs, 앱과 같은 저장 함수)
//   argo runner [update|reset|models <러너>] 러너 실행기(Claude·Codex·Antigravity CLI) 버전 보기·개별 업데이트(src/runners/tool-update.mjs — 앱 설정 화면과 같은 함수)
//   argo update [--check] 최신 버전 확인·설치(공식 설치 스크립트 재실행). 서비스로 등록한 argo run은 스스로 자동 업데이트한다(src/cli/update.mjs)
// 회사 데이터는 ~/.argo/cli-workspaces(ARGO_ROOT) — 같은 맥의 상주·앱 폴더와 따로(기기 세션 단일 소유). 같은 계정의 앱과 동기화로 같은 회사·기억을 본다.
// 단 **Argo 앱에 들어 있는 argo**(앱 모드 — ARGO_CLI_APP=1 또는 앱 번들에서 실행)는 앱 데이터 폴더를 같이 쓴다(설계 2-2, 2026-10-01): 동기화·상주·서비스 등록은 앱이 맡고 CLI는 하지 않는다,
// 앱이 실행 중이면 로그인은 앱에서 한다. 대화·결재·카드 파일은 프로세스 간 잠금(src/mutex.mjs withLock file)이 지킨다.
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { Writable, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { applyCliEnv, writeConfig, cliHome, cliLang, cliMode, appDataRoot, accountRoot, isAppShared, readAppVersion, appVersionChanged } from '../src/cli/env.mjs';
import { serverRunning } from '../src/server-presence.mjs';
import { launchdPlist, systemdUnit, runArgs, installLinuxUserService, userBusEnv } from '../src/cli/service.mjs';
import { banner, parseInput, style, fit, termWidth, isCoreLog, cliHintText, hostAutoConnect, pasteFilter, unpaste, similarAgents, termSafe } from '../src/cli/ui.mjs';

// 사용자에게 필요 없는 경고는 숨긴다 — node:sqlite(기억 인덱스)의 ExperimentalWarning, SDK의 canUseTool 안내
// (Argo는 도구 허용을 PreToolUse 훅으로 처리한다 — #587). 대화 중 진행 줄 사이에 끼어들었다(실측). 다른 경고는 그대로 보인다.
const QUIET_WARNINGS = new Set(['CLAUDE_SDK_CAN_USE_TOOL_SHADOWED']);
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w?.name !== 'ExperimentalWarning' && !QUIET_WARNINGS.has(w?.code)) console.warn(`${w.name}: ${w.message}`); });

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const userRoot = !!process.env.ARGO_ROOT; // 사용자가 직접 준 데이터 폴더는 모드와 무관하게 존중
let cfg = applyCliEnv({ repoRoot: REPO }); // src 모듈보다 먼저(WS_ROOT 고정 전)
const appShared = isAppShared({ repoRoot: REPO }); // 앱 모드이고 데이터 폴더가 앱 폴더 — 앱과 같은 폴더를 같이 쓴다
const startVersion = appShared ? readAppVersion(REPO) : null;
// macOS Dock — 번들 node로 실행하면 MCP·npx 자식이 번들 node라 제목을 설정할 때 Dock 아이콘이 생긴다(#539). shim이 NODE_OPTIONS를 넣어 주지만 번들 server에서 직접 실행했거나 심 파일이 아직 없었다면 여기서 건다.
if (appShared && process.platform === 'darwin') {
  const { setupNoDock, withNoDock, noDockShimPath } = await import('../src/no-dock.mjs');
  if (withNoDock(process.env.NODE_OPTIONS, noDockShimPath()) !== String(process.env.NODE_OPTIONS ?? '').trim()) await setupNoDock();
}
let localMode = cliMode(cfg) === 'local'; // 로그인 없이 이 컴퓨터에서만 — 앱 데이터 폴더를 같이 쓴다(유건 결정 2026-09-30)
/** 모드를 바꾼다 — src를 불러오기 전에만 부를 수 있다(ARGO_ROOT가 불러오는 순간 고정). */
function setMode(mode) {
  cfg = writeConfig({ mode }); localMode = mode === 'local';
  if (!userRoot && !appShared) process.env.ARGO_ROOT = localMode ? appDataRoot() : accountRoot(); // 앱 모드는 폴더가 이미 앱 폴더로 고정
  guardLocal();
}
/** 로컬 모드는 앱 폴더를 같이 쓴다 — 그 폴더에 앱의 로그인 세션이 있으면(앱이 계정으로 로그인됨) CLI가 같은 refresh 토큰을
    회전시켜 GoTrue가 세션 가족째 폐기한다(#429 계열). 그때는 로컬을 쓰지 않고 계정 모드로 돌린다. 로컬은 동기화도 끈다(방어). */
function guardLocal() {
  if (!localMode) return;
  // 앱 모드 — 같은 폴더의 로그인 세션을 CLI가 같이 쓰는 것이 설계다(기기 세션 회전은 프로세스 간 잠금이 지킨다, 동기화는 꺼져 있다). 세션이 있으면 계정으로 쓴다(저장하지 않는다 — 앱에서 로그아웃하면 다시 로컬).
  if (appShared) { if (existsSync(join(process.env.ARGO_ROOT, '.device-session.json'))) localMode = false; return; }
  if (existsSync(join(process.env.ARGO_ROOT, '.device-session.json'))) { console.log(T.localAppSignedIn); setMode('account'); return; }
  process.env.ARGO_SYNC = '0';
}
const lang = cliLang(cfg);
const [cmd = '', ...rest] = process.argv.slice(2);

// 데스크톱 앱은 맥·Windows만 배포한다(release.yml) — 리눅스(서버)에는 로컬 모드 폴더를 같이 쓰는 앱이 없으니 안내에서 앱을 말하지 않는다
const desktopApp = process.platform === 'darwin' || process.platform === 'win32';
const T = {
  ko: {
    noConfig: 'Supabase 공개 설정이 없습니다. ~/.argo/cli.json에 {"supabase":{"url":"…","anonKey":"…"}}를 넣거나 NEXT_PUBLIC_SUPABASE_URL·NEXT_PUBLIC_SUPABASE_ANON_KEY를 설정하세요.',
    loginOpen: '브라우저에서 아래 주소를 열어 로그인하고 "이 터미널 로그인"을 누르세요:', loginSsh: (p, h) => `브라우저가 없는 서버라면 내 PC에서 먼저 실행하세요: ssh -L ${p}:127.0.0.1:${p} ${h}`,
    loginWait: '로그인을 기다리는 중… (Ctrl+C로 취소)', loginDone: (e) => `로그인했습니다: ${e}`, loginTimeout: '10분 안에 로그인하지 않아 취소했습니다.', loginConfirm: (e) => `이 계정으로 이 터미널을 로그인할까요? ${e} [y/N] `, loginDeclined: '취소했습니다. 브라우저에서 다시 시도하거나 Ctrl+C로 끝내세요.',
    needLogin: '먼저 로그인해야 합니다 — argo login', dead: '기기 세션이 만료·폐기됐습니다. 다시 로그인하세요 — argo login',
    finding: '클라우드에서 회사를 찾는 중…', noCompany: '이 계정의 회사가 없습니다.', newCompany: '새 회사 이름: ', pickCompany: '회사를 고르세요',
    // 회사 이름 ↔ 메신저 조직 이름(src/cli/company-name.mjs, 사용자 제보 2026-10-11)
    newCompanyDefault: (n) => `새 회사 이름 [${n}]: `, newCompanyPick: '새 회사 이름 — 메신저 조직과 같은 이름을 고르거나 직접 입력하세요', newCompanyOther: '직접 입력',
    orgLinked: (s) => `메신저 조직: ${s}`, orgMismatch: '회사 이름과 메신저 조직 이름이 다릅니다 — argo rename <새 이름>으로 회사 이름을 맞출 수 있어요(메신저 조직 이름은 메신저 설정에서 바꿉니다).',
    renameUsage: '사용법: argo rename <새 이름> — 이 컴퓨터의 회사 이름을 바꿉니다(대화 중에는 /rename <새 이름>).', renamed: (a, b) => `회사 이름을 바꿨습니다: ${a} → ${b}`,
    renameSame: (n) => `이미 같은 이름입니다: ${n} — 바꾸지 않았습니다.`, renameInvalid: '회사 이름에 제어 문자·줄바꿈은 쓸 수 없습니다.', renameTooLong: (n) => `회사 이름은 ${n}자까지입니다.`,
    renamePick: '회사가 여러 개라 어느 회사의 이름을 바꿀지 고를 수 없습니다 — 터미널에서 argo를 실행해 회사를 먼저 고른 뒤 다시 실행하세요.',
    pick: '번호: ', crews: '대화할 에이전트를 고르세요', noCrew: '에이전트가 없습니다. /hire로 에이전트를 영입하세요.',
    noSuchAgent: (n, sim) => `'${n}' 에이전트를 찾을 수 없습니다.${sim.length ? ` 혹시 이 에이전트인가요? ${sim.join(', ')}` : ''}`, chatNoName: 'argo chat 뒤에 에이전트 이름을 적으세요: argo chat <에이전트> [지시]',
    agentListHint: '에이전트 목록은 argo를 실행한 뒤 /agent로 볼 수 있습니다.', chatHint: '(빈 줄이나 /quit로 끝냅니다)',
    working: '작업 중', stopHint: 'Ctrl+C로 멈춤', stopping: '멈추는 중…', stopped: '멈췄습니다.', queued: '답이 끝나면 보냅니다',
    talkingTo: (n) => `대화 상대: ${n}`, headHint: '/agent 에이전트 바꾸기  /help 명령 보기  /quit 나가기',
    quitHint: '나가려면 /quit 또는 exit를 입력하세요.', unknownCmd: (n) => `모르는 명령입니다: /${n} — /help로 명령을 볼 수 있습니다.`,
    newDone: '새 대화를 시작했습니다. 이전 대화는 앱의 대화 기록에 보관됩니다.', serveStart: '이 터미널에서 메신저 대기를 시작합니다. 끝내려면 Ctrl+C를 누르세요.',
    noTty: 'argo 대화 화면은 터미널에서 실행하세요. 스크립트에서는 argo chat <에이전트> "지시"를 쓰세요.',
    modeAsk: 'Argo를 어떻게 쓸까요?', modes: ['계정으로 로그인 — 앱·다른 기기와 회사·에이전트·대화를 이어서 씁니다', desktopApp ? '이 컴퓨터에서만 쓰기 — 로그인 없이, 이 컴퓨터의 Argo 앱과 같은 데이터를 씁니다' : '이 컴퓨터에서만 쓰기 — 로그인 없이, 이 컴퓨터에만 저장합니다'],
    localLabel: '이 컴퓨터에서만(로그인 없음)',
    localAppSignedIn: '이 컴퓨터의 Argo 앱이 계정으로 로그인돼 있어 계정 모드로 씁니다(같은 로그인을 두 프로그램이 나눠 쓰면 로그인이 풀립니다).',
    localNoServe: desktopApp ? '이 컴퓨터에서만 쓰는 모드에서는 메신저 대기(상주)를 쓸 수 없습니다 — 메신저는 계정이 필요하고, 이 컴퓨터의 예약 작업은 Argo 앱이 맡습니다. 계정으로 쓰려면: argo login'
      : '이 컴퓨터에서만 쓰는 모드에서는 메신저 대기(상주)를 쓸 수 없습니다 — 메신저와 예약 작업 실행에는 계정이 필요합니다. 계정으로 쓰려면: argo login',
    noRunner: '이 기기에는 아직 AI가 연결되지 않았습니다. /ai로 연결하세요(연결 정보는 기기마다 따로 두고 클라우드로 보내지 않습니다).',
    hostAuto: (names) => `이 컴퓨터에 로그인된 AI(${names})로 연결했습니다. 바꾸려면 /ai를 쓰세요.`,
    help: [['/agent [이름]', '대화할 에이전트 바꾸기'], ['/new', '새 대화 시작(지금 대화는 보관)'], ['/hire', '에이전트 영입'], ['/ai', 'AI 연결'],
      ['/fire <이름>', '에이전트 해고(이름을 다시 쳐서 확인)'], ['/serve', '이 터미널에서 메신저 대기(상주)'], ['/browser', '에이전트 브라우저 준비'], ['/rename <이름>', '회사 이름 바꾸기'], ['/status', '계정·회사·기기 상태'], ['/quit, exit', '나가기'],
      ['Ctrl+C', '답하는 중이면 멈추기, 입력 중이면 지우기']], failed: (m) => `실패: ${m}`, oneLiner: '에이전트를 한 줄로 설명하세요(예: 쇼핑몰 광고 카피를 쓰는 마케터): ', crewName: '이름(비우면 자동): ', created: (n) => `영입했습니다: ${n}`,
    runners: 'AI 연결', connected: '연결됨', notConnected: '미연결', runnerPick: '연결할 AI 번호: ', method: '방식', secret: '키/토큰(입력은 보이지 않습니다): ',
    verifying: '확인 중…', saved: '연결했습니다.', invalid: '확인에 실패했습니다 — 키를 다시 확인하세요.', hostLogin: '이 컴퓨터 로그인 사용',
    // 시작 줄은 설정(역할)만 말하고, 회사·실행 담당은 동기화·리스 판정 뒤 실제 결과로 따로 알린다(src/cli/run-notice.mjs, VPS 제보 2026-10-10)
    running: (role = 'preferred') => `상주를 시작했습니다 — 메신저·루틴·쪽지·동기화(Ctrl+C로 종료). 역할: ${{ preferred: '우선 — 이 기기가 실행 담당을 먼저 맡도록 설정됨', normal: '일반 — 실행 담당은 먼저 잡은 기기가 맡음', standby: '예비 — 다른 기기가 담당하는 동안은 기다리고, 그 기기가 꺼지거나 연결이 끊기면 약 2분 뒤 이어받음' }[role]}.`,
    runCompanies: (ws) => `회사: ${ws}`, runLoading: '회사를 불러오는 중입니다(동기화 중) — 실행 담당은 확인한 뒤 알려 드립니다.', runLoaded: (ws) => `회사를 불러왔습니다: ${ws}`,
    runRole: { leader: '실행 담당: 이 기기가 맡았습니다 — 메신저·예약 작업을 이 기기가 실행합니다.', other: (h) => `실행 담당: 다른 기기(${h})가 맡고 있어 이 기기는 대기합니다 — 담당이 바뀌면 다시 알려 드립니다.`, waiting: '실행 담당: 아직 정해지지 않았습니다 — 정해지면 알려 드립니다.' },
    statusNoCompany: '- (이 기기에 아직 없습니다 — argo run이 켜져 있으면 동기화로 불러오는 중일 수 있습니다)',
    browserFound: (p) => `에이전트 브라우저: ${p}`, browserNone: '에이전트 브라우저로 쓸 Chrome/Chromium이 없습니다.', browserInstall: '헤드리스 Chrome을 ~/.argo/browsers에 설치할까요? (y/N) ',
    browserInstalling: '설치 중… (약 100MB)', browserInstalled: (p) => `설치했습니다: ${p}`, browserFail: (m) => `설치 실패: ${m}`,
    egoSeen: 'ego 브라우저 감지됨 — 에이전트별 로그인 격리가 보장되지 않아 에이전트 브라우저로 쓰지 않습니다(에이전트마다 전용 프로필을 씁니다).',
    asideSeen: 'Aside 감지됨 — 에이전트별 로그인 격리가 보장되지 않아 에이전트 브라우저로 쓰지 않습니다.',
    headless: '화면이 없는 환경이라 에이전트 브라우저는 헤드리스로 돕니다(사람이 대신 로그인해 주는 기능은 쓸 수 없습니다).',
    svcDone: (f) => `등록했습니다: ${f} — 재부팅·크래시에도 자동으로 다시 켜집니다.`, svcRemoved: '등록을 해제했습니다.', svcNone: '등록된 서비스가 없습니다.', svcWin: 'Windows 서비스 등록은 아직 지원하지 않습니다 — argo run을 직접 실행하세요.',
    svcRole: { preferred: '이 기기가 실행 담당을 우선 맡습니다 — 다른 기기(맥 등)가 맡고 있으면 이 기기에 AI가 연결돼 있을 때 잠시 뒤 넘겨받습니다(실제 담당은 argo run 로그의 "실행 담당:" 줄에 나옵니다). 다른 기기가 꺼졌을 때만 맡게 하려면 argo service install --standby로 다시 등록하세요.', normal: '실행 담당은 먼저 잡은 기기가 맡습니다.', standby: '예비 상주입니다 — 다른 기기(맥 등)가 켜져 있는 동안은 그 기기가 메신저·예약 작업을 맡고, 그 기기가 꺼지거나 연결이 끊기면 약 2분 뒤 이 서버가 이어받습니다. 그 기기가 다시 켜지면 그 기기가 되찾습니다(맥 앱도 이 버전 이상이어야 되찾습니다).' },
    svcLinger: (u) => `로그아웃·재부팅 뒤에도 계속 돌게 하려면 관리자 권한으로 한 번 실행하세요: sudo loginctl enable-linger ${u}`,
    svcNeedLinger: (u) => `사용자 서비스를 등록하려면 먼저 관리자 권한으로 한 번 실행하세요: sudo loginctl enable-linger ${u} — 그다음 argo service install을 다시 실행하세요(로그아웃·재부팅 뒤에도 상주가 켜져 있게 됩니다).`,
    svcNoBus: (u) => `사용자 systemd에 연결하지 못했습니다(systemctl --user). 이 계정(${u})으로 SSH에 직접 로그인한 셸에서 다시 실행하세요. su·sudo로 바꾼 셸이면 먼저 관리자 권한으로 sudo loginctl enable-linger ${u}를 실행하고, 그 셸에서 export XDG_RUNTIME_DIR=/run/user/$(id -u) 뒤 다시 실행하세요.`,
    appNoRun: 'Argo 앱이 이미 이 컴퓨터에서 실행을 맡습니다(메신저·루틴·쪽지·동기화). 같은 데이터 폴더에서 상주를 하나 더 켜면 둘 다 실행 담당이 됩니다. 서버에서 상주하려면 서버 설치(install.sh)의 argo를 쓰세요.',
    appRunningLogin: (f) => `Argo 앱이 실행 중입니다. 앱을 켜 둔 채 터미널에서 로그인하면 계정이 섞입니다 — 앱에서 로그인하세요.\n(앱이 꺼져 있는데 이 안내가 나오면 ${f} 파일을 지우고 다시 시도하세요.)`,
    appSignedIn: (e) => `앱 계정으로 로그인돼 있습니다: ${e} — 계정을 바꾸려면 Argo 앱에서 로그아웃하세요.`,
    appNoCompany: '이 계정의 회사가 아직 이 컴퓨터에 없습니다. Argo 앱을 열어 회사를 받아 온 뒤 다시 실행하세요.',
    appBusy: (n) => `앱에서 이 에이전트가 답하는 중입니다(${n}). 끝난 뒤 다시 보내세요.`,
    appUpdated: '앱이 업데이트됐습니다. argo를 다시 실행하세요.',
    interrupted: '터미널이 닫혀 이 지시가 중단됐습니다. 다시 보내 주세요.',
    uninstallNot: '이 argo는 설치 명령으로 설치한 것이 아니라 지우지 않습니다 — 앱에 든 argo는 앱 설정 → 기기·데이터에서, 앱은 앱 제거로 지웁니다.',
    uninstallService: (f) => `상주가 등록돼 있습니다(${f}) — 먼저 argo service uninstall을 실행하세요.`,
    uninstalled: (l) => `argo를 제거했습니다: ${l.join(', ')}\n데이터(회사·대화·로그인)는 ${cliHome()}에 남아 있습니다 — 필요 없으면 직접 지우세요.`,
    uninstallPending: (l) => `argo를 제거합니다: ${l.join(', ')}\n데이터(회사·대화·로그인)는 ${cliHome()}에 남아 있습니다 — 필요 없으면 직접 지우세요.`,
    uninstallManual: (f) => `argo가 실행 중이라 이 명령 안에서는 지울 수 없습니다. 이 창에서 다음을 실행하면 제거됩니다:\n  powershell -NoProfile -ExecutionPolicy Bypass -File "${f}"`,
    usage: '사용법: argo [run [--standby]|chat <에이전트> [지시]|agents|agent <에이전트> [rule add <규칙>|rule remove <번호>]|fire <에이전트> [--yes]|runner [update|reset|models <러너>]|login|status|rename <새 이름>|browser|service install [--standby]|service uninstall|service status|update [--check]|uninstall]  (--standby = 다른 기기가 꺼졌을 때만 실행을 맡는 예비 서버, agents = 에이전트 목록, agent = 카드 보기·일하는 방식 규칙 더하기·지우기, fire = 에이전트 해고(이름을 다시 쳐서 확인, 스크립트에서는 --yes), update = 최신 버전으로 업데이트(--check는 확인만), uninstall = 설치 명령으로 넣은 argo 제거, 데이터는 남김)',
    // 에이전트 관리(src/cli/agents.mjs, 2026-12-02) — 해고·목록·카드 보기·일하는 방식 규칙. 저장은 앱과 같은 함수
    ag: {
      none: '이 회사에 에이전트가 없습니다. argo 대화 화면에서 /hire로 영입하세요.',
      listHint: '에이전트 목록은 argo agents로 볼 수 있습니다.', showHint: '카드와 규칙 보기: argo agent <에이전트>',
      ambiguous: (n, l) => `'${n}'(이)라는 이름이 여러 에이전트에 걸립니다 — 다음 중 하나로 다시 실행하세요(@ 뒤는 slug): ${l.join(', ')}`,
      pickCompany: '회사가 여러 개라 어느 회사인지 고를 수 없습니다 — 터미널에서 argo를 실행해 회사를 먼저 고른 뒤 다시 실행하세요.',
      fireUsage: '사용법: argo fire <에이전트> [--yes] — 에이전트를 해고합니다(대화 중에는 /fire <에이전트>).', fireUsageChat: '사용법: /fire <에이전트> — 이름을 다시 쳐서 확인한 뒤 해고합니다. 목록은 /agent로 봅니다.',
      fireNeedYes: (slug) => `해고는 되돌리는 명령이 없어 확인이 필요합니다. 터미널에서 실행해 이름을 다시 치거나, 스크립트라면 --yes를 붙이세요: argo fire ${slug} --yes`,
      fireWarn: (n, slug) => `${n}(${slug})를 해고합니다 — 카드는 지우지 않고 보관함(agents/.archive)으로 옮기고, 이 에이전트의 루틴은 끕니다. 남긴 기억·대화 기록은 회사에 그대로 남습니다. 해고를 되돌리는 명령은 없습니다.`,
      fireAsk: (n) => `해고하려면 에이전트 이름을 그대로 입력하세요(${n}): `,
      fireCancelled: '이름이 맞지 않아 해고하지 않았습니다.',
      fired: (n, slug) => `해고했습니다: ${n}(${slug}) — 카드는 지우지 않고 보관함(agents/.archive)으로 옮겼습니다.`,
      firedRoutinesOff: (k) => `이 에이전트의 루틴 ${k}개를 껐습니다(지우지 않았습니다).`,
      firedNoRoutines: '이 에이전트에게 켜져 있던 루틴은 없었습니다.',
      firedRoutinesLeft: (k) => `루틴 ${k}개를 끄지 못했습니다 — 앱의 루틴 화면에서 꺼 주세요.`,
      firedSync: '계정 모드라 다른 기기에는 동기화로 반영됩니다(이 컴퓨터의 argo run·앱·argo 대화 화면이 켜져 있을 때).',
      firedCurrent: '지금 대화하던 에이전트를 해고했습니다.',
      broken: (k, names) => `카드 ${k}개를 읽지 못해 목록에서 뺐습니다: ${names}`,
      auto: '자동', defaultModel: '기본 모델', defaultEffort: '기본',
      agentUsage: '사용법: argo agent <에이전트> — 카드(역할·러너·모델·규칙)를 봅니다. 규칙: argo agent <에이전트> rule add <규칙> | rule remove <번호>',
      card: (c) => `  ${c.name} (${c.slug})\n  역할: ${c.role}\n  팀: ${c.team}\n  러너: ${c.runner} · 모델: ${c.model} · 추론 강도: ${c.effort}`,
      rulesHead: (k) => (k ? `  일하는 방식 규칙 ${k}개:` : '  일하는 방식 규칙: 없음'),
      ruleUsage: '사용법: argo agent <에이전트> rule add <규칙 한 줄> | argo agent <에이전트> rule remove <번호> — 번호는 argo agent <에이전트>에 보입니다.',
      ruleInvalid: '규칙에 제어 문자·글자 방향 문자는 쓸 수 없습니다.', ruleParen: "규칙은 '('로 시작할 수 없습니다 — 카드에서 안내 문구로 읽혀 보이지 않게 됩니다.",
      ruleExists: '이미 있는 규칙입니다.', ruleNone: '이 에이전트에는 지울 규칙이 없습니다.',
      ruleNoNumber: (n, k) => `규칙 번호가 맞지 않습니다: ${n} — 1부터 ${k} 사이 번호를 쓰세요(argo agent <에이전트>로 확인).`,
      ruleAdded: (n) => `${n}의 일하는 방식에 규칙을 더했습니다. 다음 대화부터 적용됩니다.`,
      ruleRemoved: (n, r) => `${n}의 규칙을 지웠습니다: ${r}`,
    },
    // argo update · 상주 자동 업데이트(src/cli/update.mjs, 2026-12-01)
    upd: {
      app: 'Argo 앱에 든 argo입니다 — 앱이 스스로 업데이트하고, argo도 앱과 함께 바뀝니다(앱 설정 → 업데이트).',
      checkFailed: (m) => `최신 버전을 확인하지 못했습니다(${m}) — 네트워크를 확인하고 다시 실행하세요.`,
      dev: (c, v) => `저장소에서 실행 중인 argo입니다(지금 ${c}, 최신 릴리스 ${v}) — git pull로 업데이트하세요.`,
      unknown: (c, v) => `이 argo는 설치 명령으로 설치한 것이 아니라 업데이트하지 않습니다(지금 ${c}, 최신 릴리스 ${v}).`,
      same: (c) => `최신 버전입니다: ${c}`,
      missing: (c, v) => `새 버전 ${v}이 나왔지만 이 컴퓨터용 파일이 아직 올라오지 않았습니다(지금 ${c}) — 잠시 뒤 다시 실행하세요.`,
      available: (c, v) => `새 버전이 있습니다: ${c} → ${v} — argo update로 설치합니다.`,
      windows: (c, v, cmd) => `새 버전이 있습니다: ${c} → ${v}\n실행 중인 argo는 자기 파일을 바꿀 수 없습니다 — argo 창을 모두 닫은 뒤 PowerShell에서 실행하세요:\n  ${cmd}`,
      oddPlace: (d) => `설치 폴더가 예상과 다릅니다(${d}) — 설치 명령을 직접 다시 실행하세요.`,
      installing: (c, v) => `업데이트합니다: ${c} → ${v} (설치 스크립트가 해시를 확인하고, 실패하면 이전 버전으로 되돌립니다)`,
      installFailed: (s) => `업데이트하지 못했습니다(종료 코드 ${s}) — 위 안내를 확인하세요. 지금 버전은 그대로입니다.`,
      autoOff: '[argo] 자동 업데이트: 꺼져 있습니다(ARGO_AUTO_UPDATE=0 또는 ~/.argo/auto-update-off) — argo update로 직접 업데이트할 수 있습니다',
      autoNotService: '[argo] 자동 업데이트: 서비스로 등록하지 않은 argo run은 자동 업데이트하지 않습니다 — argo service install로 등록하거나 argo update로 직접 업데이트하세요',
      autoCheckFailed: (m, min) => `[argo] 자동 업데이트: 최신 버전 확인 실패(${m}) — ${min}분 뒤 다시 확인합니다`,
      autoDeferred: (v) => `[argo] 자동 업데이트: 새 버전 ${v} — 에이전트가 일하는 중이라 끝난 뒤 설치합니다`,
      autoStarting: (c, v) => `[argo] 자동 업데이트: ${c} → ${v} 설치를 시작합니다 — 상주가 잠시 멈췄다가 새 버전으로 다시 켜집니다`,
      autoLaunchFailed: (m, h) => `[argo] 자동 업데이트: 설치를 시작하지 못했습니다(${m}) — ${h}시간 뒤 다시 시도합니다`,
      autoDone: (a, b) => `[argo] 자동 업데이트: ${a ?? '?'} → ${b} 완료`,
      autoLastFailed: (v, f) => `[argo] 자동 업데이트: 지난번 ${v} 설치가 끝나지 않았습니다(기록: ${f}) — 정해진 간격 뒤 다시 시도합니다`,
    },
    status: (s) => `계정: ${s.email || '(로그인 안 됨)'}\n데이터: ${s.root}\n회사: ${s.companies}\n기기: ${s.device}`,
    statusOversize: (name, n, names, mb) => `동기화 제외(크기 초과) — ${name}: ${n}개 (${names}) · ${mb}MB를 넘는 파일은 기기 간에 주고받지 않습니다`,
  },
  en: {
    noConfig: 'Missing Supabase public config. Put {"supabase":{"url":"…","anonKey":"…"}} in ~/.argo/cli.json or set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.',
    loginOpen: 'Open this address in a browser, sign in, and press "Sign in this terminal":', loginSsh: (p, h) => `On a server without a browser, run this on your PC first: ssh -L ${p}:127.0.0.1:${p} ${h}`,
    loginWait: 'Waiting for sign-in… (Ctrl+C to cancel)', loginDone: (e) => `Signed in: ${e}`, loginTimeout: 'Cancelled — no sign-in within 10 minutes.', loginConfirm: (e) => `Sign this terminal in as this account? ${e} [y/N] `, loginDeclined: 'Cancelled. Try again in the browser, or press Ctrl+C to quit.',
    needLogin: 'Sign in first — argo login', dead: 'This device session expired or was revoked. Sign in again — argo login',
    finding: 'Looking for your companies in the cloud…', noCompany: 'No company for this account yet.', newCompany: 'New company name: ', pickCompany: 'Choose a company',
    newCompanyDefault: (n) => `New company name [${n}]: `, newCompanyPick: 'New company name — pick your messenger organization\'s name or type your own', newCompanyOther: 'Type a name',
    orgLinked: (s) => `Messenger organization: ${s}`, orgMismatch: 'Your company name differs from your messenger organization name — run argo rename <new name> to match it (rename the organization in messenger settings).',
    renameUsage: 'Usage: argo rename <new name> — renames the company on this computer (/rename <new name> while chatting).', renamed: (a, b) => `Renamed the company: ${a} → ${b}`,
    renameSame: (n) => `Already named ${n} — nothing changed.`, renameInvalid: 'Company names can\'t contain control characters or line breaks.', renameTooLong: (n) => `Company names can be up to ${n} characters.`,
    renamePick: 'You have several companies, so argo can\'t tell which one to rename — run argo in a terminal and choose a company first, then run this again.',
    pick: 'Number: ', crews: 'Choose an agent to talk to', noCrew: 'No agents yet. Hire one with /hire.',
    noSuchAgent: (n, sim) => `No agent named '${n}'.${sim.length ? ` Did you mean: ${sim.join(', ')}?` : ''}`, chatNoName: 'Add an agent name after argo chat: argo chat <agent> [message]',
    agentListHint: 'To see your agents, run argo and type /agent.', chatHint: '(empty line or /quit to leave)',
    working: 'Working', stopHint: 'Ctrl+C to stop', stopping: 'Stopping…', stopped: 'Stopped.', queued: 'will send when the reply ends',
    talkingTo: (n) => `Talking to: ${n}`, headHint: '/agent switch agent  /help commands  /quit leave',
    quitHint: 'Type /quit or exit to leave.', unknownCmd: (n) => `Unknown command: /${n} — see /help.`,
    newDone: 'Started a new conversation. The previous one is kept in the app\'s history.', serveStart: 'Starting messenger standby in this terminal. Press Ctrl+C to stop.',
    noTty: 'Run the argo chat screen in a terminal. From scripts, use argo chat <agent> "message".',
    modeAsk: 'How do you want to use Argo?', modes: ['Sign in with an account — continue companies, agents and chats with the app and other devices', desktopApp ? 'This computer only — no sign-in, same data as the Argo app on this computer' : 'This computer only — no sign-in, stored only on this computer'],
    localLabel: 'This computer only (not signed in)',
    localAppSignedIn: 'The Argo app on this computer is signed in to an account, so using account mode (two programs sharing one sign-in would sign you out).',
    localNoServe: desktopApp ? 'Messenger standby is not available in this-computer-only mode — the messenger needs an account, and the Argo app runs scheduled work on this computer. To use an account: argo login'
      : 'Messenger standby is not available in this-computer-only mode — the messenger and scheduled work need an account. To use an account: argo login',
    noRunner: 'No AI is connected on this device yet. Connect one with /ai (connection details stay on each device and never go to the cloud).',
    hostAuto: (names) => `Connected with the AI signed in on this computer (${names}). Use /ai to change.`,
    help: [['/agent [name]', 'switch agent'], ['/new', 'start a new conversation (current one is kept)'], ['/hire', 'hire an agent'], ['/ai', 'AI connections'],
      ['/fire <name>', 'fire an agent (type its name to confirm)'], ['/serve', 'messenger standby in this terminal'], ['/browser', 'prepare the agent browser'], ['/rename <name>', 'rename the company'], ['/status', 'account, company, device'], ['/quit, exit', 'leave'],
      ['Ctrl+C', 'stop the reply, or clear the line']], failed: (m) => `Failed: ${m}`, oneLiner: 'Describe the agent in one line (e.g. a marketer who writes ad copy): ', crewName: 'Name (blank = auto): ', created: (n) => `Hired: ${n}`,
    runners: 'AI connections', connected: 'connected', notConnected: 'not connected', runnerPick: 'AI to connect (number): ', method: 'Method', secret: 'Key/token (input hidden): ',
    verifying: 'Checking…', saved: 'Connected.', invalid: 'Check failed — verify the key.', hostLogin: "Use this computer's login",
    running: (role = 'preferred') => `Started — messenger, routines, agent mail, sync (Ctrl+C to stop). Role: ${{ preferred: 'preferred — set to take the execution role first', normal: 'normal — the device that takes the execution role first keeps it', standby: 'standby — waits while another device runs things and takes over about 2 minutes after that device turns off or loses its connection' }[role]}.`,
    runCompanies: (ws) => `Companies: ${ws}`, runLoading: 'Loading your companies (syncing) — the execution role will be shown once it is decided.', runLoaded: (ws) => `Companies loaded: ${ws}`,
    runRole: { leader: 'Execution role: this device has it — it runs the messenger and scheduled work.', other: (h) => `Execution role: another device (${h}) has it, so this device is waiting — you'll see a new line if that changes.`, waiting: 'Execution role: not decided yet — you\'ll see a line once it is.' },
    statusNoCompany: "- (none on this device yet — if argo run is on, it may still be syncing them)",
    browserFound: (p) => `Agent browser: ${p}`, browserNone: 'No Chrome/Chromium available for the agent browser.', browserInstall: 'Install headless Chrome into ~/.argo/browsers? (y/N) ',
    browserInstalling: 'Installing… (about 100MB)', browserInstalled: (p) => `Installed: ${p}`, browserFail: (m) => `Install failed: ${m}`,
    egoSeen: 'ego browser detected — not used for agents because per-agent login isolation is not guaranteed (each agent keeps its own profile).',
    asideSeen: 'Aside detected — not used for agents because per-agent login isolation is not guaranteed.',
    headless: 'No display here, so the agent browser runs headless (handing a login to a person is unavailable).',
    svcDone: (f) => `Registered: ${f} — restarts automatically after reboots and crashes.`, svcRemoved: 'Unregistered.', svcNone: 'No service registered.', svcWin: 'Windows service registration is not supported yet — run argo run directly.',
    svcRole: { preferred: 'This device takes the execution role first — if another device (a Mac, say) has it, this device takes it over shortly when an AI is connected here (the actual holder shows in the argo run log as an "Execution role:" line). To have it run things only while your other device is off, register again with argo service install --standby.', normal: 'The device that takes the execution role first keeps it.', standby: 'Standby service — while another device (a Mac, say) is on, that device handles the messenger and scheduled work; about 2 minutes after it turns off or loses its connection, this server takes over. When that device comes back, it takes the role back (its Argo app needs this version or later).' },
    svcLinger: (u) => `To keep it running after you log out or reboot, run this once with admin rights: sudo loginctl enable-linger ${u}`,
    svcNeedLinger: (u) => `To register the background service, first run this once with admin rights: sudo loginctl enable-linger ${u} — then run argo service install again (it also keeps the service running after you log out or reboot).`,
    svcNoBus: (u) => `Couldn't reach the user systemd (systemctl --user). Run this again from a shell where you logged in over SSH as ${u}. If you switched users with su or sudo, first run sudo loginctl enable-linger ${u} with admin rights, then export XDG_RUNTIME_DIR=/run/user/$(id -u) in that shell and run it again.`,
    appNoRun: 'The Argo app already handles background work on this computer (messenger, routines, agent mail, sync). A second resident on the same data folder would make both think they own the work. To run a resident on a server, use the argo from the server install (install.sh).',
    appRunningLogin: (f) => `The Argo app is running. Signing in from the terminal while the app is open would mix accounts — sign in from the app.\n(If the app is closed but you still see this, delete ${f} and try again.)`,
    appSignedIn: (e) => `Signed in with the app's account: ${e} — to change accounts, sign out in the Argo app.`,
    appNoCompany: "This account's company isn't on this computer yet. Open the Argo app so it can fetch your company, then run again.",
    appBusy: (n) => `The app is answering this agent right now (${n}). Send again when it finishes.`,
    appUpdated: 'The app was updated. Run argo again.',
    interrupted: 'The terminal closed, so this message was interrupted. Please send it again.',
    uninstallNot: "This argo wasn't installed with the install command, so it isn't removed — remove the app's argo in app settings → Devices & data, or uninstall the app.",
    uninstallService: (f) => `A background service is registered (${f}) — run argo service uninstall first.`,
    uninstalled: (l) => `Removed argo: ${l.join(', ')}\nYour data (companies, chats, sign-in) stays in ${cliHome()} — delete it yourself if you don't need it.`,
    uninstallPending: (l) => `Removing argo: ${l.join(', ')}\nYour data (companies, chats, sign-in) stays in ${cliHome()} — delete it yourself if you don't need it.`,
    uninstallManual: (f) => `argo is running, so it can't remove itself from inside this command. Run this in this window to remove it:\n  powershell -NoProfile -ExecutionPolicy Bypass -File "${f}"`,
    usage: 'Usage: argo [run [--standby]|chat <agent> [message]|agents|agent <agent> [rule add <rule>|rule remove <number>]|fire <agent> [--yes]|runner [update|reset|models <runner>]|login|status|rename <new name>|browser|service install [--standby]|service uninstall|service status|update [--check]|uninstall]  (--standby = a standby server that runs things only while your other device is off; agents = list agents; agent = show an agent\'s card, add or remove a working rule; fire = fire an agent (type its name to confirm, --yes from scripts); update = update to the latest version (--check only checks); uninstall = remove an argo installed with the install command; data is kept)',
    ag: {
      none: 'This company has no agents yet. Hire one with /hire in the argo chat screen.',
      listHint: 'To see your agents, run argo agents.', showHint: "To see an agent's card and rules: argo agent <agent>",
      ambiguous: (n, l) => `'${n}' matches more than one agent — run it again with one of these (the part after @ is the slug): ${l.join(', ')}`,
      pickCompany: "You have several companies, so argo can't tell which one to use — run argo in a terminal and choose a company first, then run this again.",
      fireUsage: 'Usage: argo fire <agent> [--yes] — fires an agent (/fire <agent> while chatting).', fireUsageChat: 'Usage: /fire <agent> — fires the agent after you type its name to confirm. See your agents with /agent.',
      fireNeedYes: (slug) => `Firing can't be undone with a command, so it needs confirmation. Run it in a terminal and type the name again, or add --yes in a script: argo fire ${slug} --yes`,
      fireWarn: (n, slug) => `Firing ${n} (${slug}) — the card isn't deleted; it moves to the archive (agents/.archive), and this agent's routines are turned off. Memories and chat history it left stay with the company. There is no command to undo a firing.`,
      fireAsk: (n) => `To fire, type the agent's name exactly (${n}): `,
      fireCancelled: "The name didn't match, so nothing was fired.",
      fired: (n, slug) => `Fired: ${n} (${slug}) — the card wasn't deleted; it moved to the archive (agents/.archive).`,
      firedRoutinesOff: (k) => `Turned off ${k} routine(s) of this agent (not deleted).`,
      firedNoRoutines: 'This agent had no routines turned on.',
      firedRoutinesLeft: (k) => `Couldn't turn off ${k} routine(s) — turn them off on the Routines screen in the app.`,
      firedSync: 'Signed in, so this reaches your other devices through sync (while argo run, the app, or the argo chat screen is running on this computer).',
      firedCurrent: 'You fired the agent you were talking to.',
      broken: (k, names) => `Couldn't read ${k} card(s), left out of the list: ${names}`,
      auto: 'auto', defaultModel: 'default model', defaultEffort: 'default',
      agentUsage: 'Usage: argo agent <agent> — shows the card (role, runner, model, rules). Rules: argo agent <agent> rule add <rule> | rule remove <number>',
      card: (c) => `  ${c.name} (${c.slug})\n  Role: ${c.role}\n  Team: ${c.team}\n  Runner: ${c.runner} · Model: ${c.model} · Effort: ${c.effort}`,
      rulesHead: (k) => (k ? `  Working rules (${k}):` : '  Working rules: none'),
      ruleUsage: 'Usage: argo agent <agent> rule add <one-line rule> | argo agent <agent> rule remove <number> — numbers are shown by argo agent <agent>.',
      ruleInvalid: "Rules can't contain control or text-direction characters.", ruleParen: "A rule can't start with '(' — the card would read it as a note and hide it.",
      ruleExists: 'That rule already exists.', ruleNone: 'This agent has no rules to remove.',
      ruleNoNumber: (n, k) => `No rule number ${n} — use a number from 1 to ${k} (see argo agent <agent>).`,
      ruleAdded: (n) => `Added a working rule to ${n}. It applies from the next conversation.`,
      ruleRemoved: (n, r) => `Removed ${n}'s rule: ${r}`,
    },
    upd: {
      app: "This is the argo inside the Argo app — the app updates itself and its argo with it (app settings → Updates).",
      checkFailed: (m) => `Couldn't check the latest version (${m}) — check your network and run it again.`,
      dev: (c, v) => `This argo runs from a source checkout (now ${c}, latest release ${v}) — update it with git pull.`,
      unknown: (c, v) => `This argo wasn't installed with the install command, so it isn't updated (now ${c}, latest release ${v}).`,
      same: (c) => `You're on the latest version: ${c}`,
      missing: (c, v) => `Version ${v} is out, but the file for this computer isn't uploaded yet (now ${c}) — try again in a little while.`,
      available: (c, v) => `A new version is available: ${c} → ${v} — run argo update to install it.`,
      windows: (c, v, cmd) => `A new version is available: ${c} → ${v}\nA running argo can't replace its own files — close every argo window, then run this in PowerShell:\n  ${cmd}`,
      oddPlace: (d) => `The install folder isn't where the installer expects it (${d}) — run the install command yourself.`,
      installing: (c, v) => `Updating: ${c} → ${v} (the installer checks the file hash and restores the previous version if anything fails)`,
      installFailed: (s) => `The update didn't finish (exit code ${s}) — see the messages above. You're still on the current version.`,
      autoOff: '[argo] Auto update: off (ARGO_AUTO_UPDATE=0 or ~/.argo/auto-update-off) — you can still update with argo update',
      autoNotService: "[argo] Auto update: an argo run that isn't registered as a service doesn't update itself — register it with argo service install or update with argo update",
      autoCheckFailed: (m, min) => `[argo] Auto update: couldn't check the latest version (${m}) — checking again in ${min} min`,
      autoDeferred: (v) => `[argo] Auto update: version ${v} is out — waiting until the agents finish their work`,
      autoStarting: (c, v) => `[argo] Auto update: installing ${c} → ${v} — the service stops for a moment and comes back on the new version`,
      autoLaunchFailed: (m, h) => `[argo] Auto update: couldn't start the install (${m}) — trying again in ${h} h`,
      autoDone: (a, b) => `[argo] Auto update: ${a ?? '?'} → ${b} done`,
      autoLastFailed: (v, f) => `[argo] Auto update: the last install of ${v} didn't finish (log: ${f}) — it will try again after a wait`,
    },
    status: (s) => `Account: ${s.email || '(not signed in)'}\nData: ${s.root}\nCompanies: ${s.companies}\nDevice: ${s.device}`,
    statusOversize: (name, n, names, mb) => `Not synced (too large) — ${name}: ${n} (${names}) · files over ${mb} MB aren't synced between devices`,
  },
}[lang];
// src를 불러오기 전 — 로컬인데 앱 폴더에 로그인이 있으면 계정 모드로.
guardLocal();

/* ─── 입력 ─── */
let muted = false;
const out = new Writable({ write(chunk, _e, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
let current = null; // 답하는 중인 턴 { ws, slug, turnId, stopping } — 신호 처리기(아래 makeRl·abandonTurn)가 쓰므로 입력 구획 맨 위에 둔다(선언 전 접근 방지)
let onSigint = null; // 대화 화면이 켜지면 Ctrl+C를 가져간다(나가지 않음). 그 전(로그인·회사 고르기)은 종전대로 종료.
let onQueuedLine = null; // 답하는 중에 친 줄 — 질문이 떠 있지 않을 때 readline이 'line'으로만 알린다
// 입력 앞단 — 여러 줄 붙여넣기를 한 메시지로(bracketed paste 안의 줄바꿈 → ⏎). readline은 이 변환기를 입력으로 읽고,
// 원시 모드 요청은 실제 터미널로 넘긴다. readline을 다시 만들어도(Ctrl+D) 같은 변환기를 쓴다.
let ttyIn = null;
function pasteAwareInput() {
  if (ttyIn) return ttyIn;
  const dec = new StringDecoder('utf8'); const filter = pasteFilter();
  ttyIn = new Transform({ transform(chunk, _e, cb) { cb(null, filter(dec.write(chunk))); } });
  Object.assign(ttyIn, { isTTY: true, setRawMode: (on) => { process.stdin.setRawMode(on); return ttyIn; } });
  process.stdin.pipe(ttyIn);
  process.stdout.write('\x1b[?2004h'); // 터미널에 붙여넣기 표지를 요청
  process.on('exit', () => { try { process.stdout.write('\x1b[?2004l'); process.stdin.setRawMode(false); } catch { /* 이미 닫힘 */ } });
  return ttyIn;
}
/** 대화 화면 밖(한 번 실행·로그인·회사 고르기)의 Ctrl+C·SIGINT — 진행 중이던 턴이 있으면 중단 기록으로 마무리한 뒤 130으로 끝낸다("답 대기"가 앱에 남지 않게, 독립 검수 #800 LOW-1).
    대화 화면은 onSigint가 가져간다(턴만 멈춤). 아래 abandonTurn은 함수 선언이라 호이스팅된다. */
function interruptExit() { process.exitCode = 130; abandonTurn().finally(() => process.exit(130)); }
process.on('SIGINT', () => { if (!onSigint) interruptExit(); });
const makeRl = () => {
  if (!process.stdin.isTTY) return null;
  const r = createInterface({ input: pasteAwareInput(), output: out, terminal: true });
  r.on('SIGINT', () => (onSigint ? onSigint() : interruptExit()));
  r.on('line', (l) => onQueuedLine?.(l));
  return r;
};
let rl = makeRl();
const ask = async (q) => {
  for (;;) {
    if (!rl) return '';
    try { return unpaste(await rl.question(q)).trim(); }
    catch (e) {
      // Ctrl+D는 입력을 닫는다(실측) — 대화 화면은 /quit·exit로만 닫으므로 입력을 다시 연다. 그 밖(로그인 등)은 종전대로.
      if (!onSigint || e?.code !== 'ABORT_ERR') throw e;
      if (rl.closed) rl = makeRl();
    }
  }
};
const askSecret = async (q) => { process.stdout.write(q); muted = true; try { return await ask(''); } finally { muted = false; process.stdout.write('\n'); } };
async function choose(title, items) {
  console.log(`\n${title}`); items.forEach((it, i) => console.log(`  ${i + 1}. ${it}`));
  const n = Number(await ask(T.pick)); return n >= 1 && n <= items.length ? n - 1 : -1;
}
const hasDisplay = () => process.platform !== 'linux' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
function openUrl(url) {
  if (!hasDisplay()) return;
  if (process.env.ARGO_NO_OPEN === '1') return; // 시험·자동화: 실제 브라우저를 열지 않는다(주소는 이미 화면에 출력됨) — 테스트가 사용자 기본 브라우저에 창을 띄우던 사고(2026-10-01)
  const [bin, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { stdio: 'ignore', detached: true }).unref(); } catch { /* 주소는 이미 화면에 있다 */ }
}

/* ─── 로그인·회사 ─── */
async function currentSession() {
  const d = await import('../src/devicesession.mjs');
  const s = d.loadDeviceSession();
  return s && !d.deviceSessionDead() ? s : null;
}
async function login() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) { console.error(T.noConfig); process.exit(1); }
  if (appShared) { // 앱 폴더에 쓴다 — 앱이 실행 중이면(로그인 세션이 생겨도 앱의 동기화 루프는 부팅 때 한 번만 판단해 시작되지 않는다, 검토 M-c) 어느 경우든 거절
    const running = serverRunning(process.env.ARGO_ROOT);
    if (running) { console.error(T.appRunningLogin(running.file)); process.exit(1); }
    const live = await currentSession(); // 앱 폴더에 유효한 세션이 있으면 다른 계정으로 덮지 않는다
    if (live) { console.error(T.appSignedIn(live.user?.email || live.user?.id)); process.exit(1); }
  }
  const { startLoginServer } = await import('../src/cli/login.mjs');
  // 저장 전 터미널 확인(검수 L1) — 같은 컴퓨터의 다른 프로세스가 자기 계정을 밀어 넣어도 사람이 거절한다. 입력 장치가 없으면(파이프) 확인을 건너뛴다 —
  // 그때도 첫 주소의 비밀값·같은 출처 검사는 그대로다.
  const confirm = rl ? async (u) => { const ok = /^y/i.test(await ask(`\n${T.loginConfirm(u.email || u.id)}`)); if (!ok) console.log(T.loginDeclined); return ok; } : undefined;
  // 앱 모드 — 로그인을 기다리는 동안 앱이 켜질 수 있다. 저장 직전에 다시 확인해 거절한다(앱이 켜진 채 세션이 써지면 앱의 동기화 루프가 시작되지 않는다, 독립 검수 #800 LOW-3)
  const save = appShared ? async (session) => {
    const running = serverRunning(process.env.ARGO_ROOT);
    if (running) { console.error(`\n${T.appRunningLogin(running.file)}`); process.exit(1); }
    return (await import('../src/devicesession.mjs')).saveDeviceSession({ url, anonKey, session });
  } : undefined;
  const srv = await startLoginServer({ supabaseUrl: url, anonKey, lang, port: Number(process.env.ARGO_LOGIN_PORT) || undefined, confirm, save });
  console.log(`${T.loginOpen}\n\n  ${srv.url}\n`);
  if (!hasDisplay()) console.log(`${T.loginSsh(srv.port, `${process.env.USER ?? 'user'}@${hostname()}`)}\n`);
  openUrl(srv.url); console.log(T.loginWait);
  const timer = setTimeout(() => { console.error(T.loginTimeout); process.exit(1); }, 10 * 60_000);
  const user = await srv.done; clearTimeout(timer); await srv.close();
  console.log(T.loginDone(user.email || user.id));
  if (appShared) { // 앱의 로그인 경로(app/api/device/login)와 같은 이어짐 — 로컬(게스트)로 쓰던 회사·계정 자격을 이 계정으로 귀속한다(주인 없는 회사가 목록에서 빠지지 않게, 검토 M-c)
    try {
      const { guestModeOn } = await import('../src/gueststate.mjs');
      if (guestModeOn()) { const { claimOrDefer } = await import('../src/accountclaim.mjs'); const r = await claimOrDefer(user.id); if (r?.error) console.error(T.failed(String(r.error).slice(0, 300))); } // 앱 로그인 경로와 같은 claimOrDefer — 실패하면 대기 표지(같은 uid로 동기화가 10분 뒤 다시)
    } catch (e) { console.error(T.failed(String(e?.message || e).slice(0, 300))); }
  }
  return user;
}
async function requireSession({ interactive }) {
  let s = await currentSession();
  if (!s && interactive) { await login(); s = await currentSession(); }
  if (!s) { const { deviceSessionDead } = await import('../src/devicesession.mjs'); console.error(deviceSessionDead() ? T.dead : T.needLogin); process.exit(1); }
  return s;
}
/** 신원 — 로컬 모드는 앱의 로컬 시작과 같은 'local'(표시 파일 .guest-mode.json을 켠다), 계정 모드는 기기 세션. */
async function identity({ interactive }) {
  if (!localMode) return requireSession({ interactive });
  const { guestModeOn, enableGuestMode } = await import('../src/gueststate.mjs');
  if (!guestModeOn()) await enableGuestMode();
  return { user: { id: 'local', email: '' } };
}
async function ownCompanies(uid) {
  const { listCompanies } = await import('../src/hub.mjs');
  // 'local' = 주인 없는 회사(앱 로컬 모드와 같은 규칙 — app/api/companies)
  return (await listCompanies()).filter((c) => (uid === 'local' ? !c.ownerId : c.ownerId === uid));
}
/** 회사 고르기 — 로컬에 없으면 동기화로 클라우드에서 찾아 온다(최대 40초). 대화형이면 새로 만들 수 있다. */
async function pickCompany(uid, { interactive }) {
  let list = await ownCompanies(uid);
  if (!list.length && uid !== 'local' && appShared) { console.error(T.appNoCompany); process.exit(1); } // 앱 CLI는 동기화를 하지 않는다 — 40초를 기다리거나 새 회사를 권하면 회사가 중복된다(검토 L-h)
  if (!list.length && uid !== 'local') { // 로컬은 클라우드가 없다
    const { ensureSync } = await import('../src/sync.mjs'); ensureSync();
    console.log(T.finding);
    for (let i = 0; i < 20 && !list.length; i++) { await new Promise((r) => setTimeout(r, 2000)); list = await ownCompanies(uid); }
  }
  const saved = list.find((c) => c.id === cfg.ws);
  if (saved) return saved.id;
  if (list.length === 1) return list[0].id;
  if (list.length > 1 && interactive) { const i = await choose(T.pickCompany, list.map((c) => `${termSafe(c.name)} (${c.id})`)); if (i >= 0) { writeConfig({ ws: list[i].id }); return list[i].id; } }
  if (!interactive) { console.error(T.noCompany); process.exit(1); }
  console.log(T.noCompany);
  const name = await newCompanyName(uid); if (!name) process.exit(0);
  const { createCompany } = await import('../src/workspace.mjs');
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); // 앱과 같은 규칙(app/api/companies/route.js)
  const ws = `${base || 'co'}-${Date.now().toString(36).slice(-4)}`;
  await createCompany(ws, name, 'captain', uid === 'local' ? null : uid, lang); // 표준 스캐폴드를 앱과 같은 함수로 — 로컬은 주인 없음(나중에 로그인하면 앱에서 클레임)
  writeConfig({ ws }); return ws;
}

/** 새 회사 이름 — 계정이면 내 메신저 조직 이름을 기본값으로(읽기 1건, src/cli/company-name.mjs). 로컬·조회 실패·조직 없음은 종전 질문 그대로. */
async function newCompanyName(uid) {
  const { readerSession, myOrgNames, chooseNewCompanyName } = await import('../src/cli/company-name.mjs');
  let orgs = [];
  if (uid !== 'local') {
    try { const c = await readerSession(); orgs = c ? await myOrgNames(c) : []; } catch { orgs = []; } // 안내용 — 실패해도 회사 만들기는 막지 않는다
  }
  return chooseNewCompanyName({ orgs, ask, choose, T });
}
/** 회사 옆 메신저 조직 안내 줄(status·run) — 계정일 때 읽기 1건. 실패·연결 없음이면 빈 목록(안내만이라 조용히). */
async function orgLines(list) {
  if (localMode || !list.length) return [];
  try {
    const { readerSession, linkedOrgNames, orgNoticeLines } = await import('../src/cli/company-name.mjs');
    const c = await readerSession(); if (!c) return [];
    return orgNoticeLines(list, await linkedOrgNames(c, list.map((x) => x.id)), T);
  } catch { return []; }
}
/** 회사 이름 바꾸기 — company.json만(DB 쓰기 없음). 같은 이름이면 쓰지 않는다. 동기화를 쓰는 계정은 상주(argo run·앱)가 파일 변경을 다음 주기에 올린다. */
async function renameCmd(ws, name) {
  if (!String(name ?? '').trim()) { console.error(T.renameUsage); return false; }
  const { renameCompany, COMPANY_NAME_MAX } = await import('../src/cli/company-name.mjs');
  try {
    const r = await renameCompany(ws, name);
    console.log(r.changed ? T.renamed(r.from, r.to) : T.renameSame(r.to)); return true;
  } catch (e) {
    if (e?.code === 'invalid') { console.error(T.renameInvalid); return false; }
    if (e?.code === 'long') { console.error(T.renameTooLong(COMPANY_NAME_MAX)); return false; }
    if (e?.code === 'empty') { console.error(T.renameUsage); return false; }
    throw e;
  }
}
/** 이름을 바꿀 회사 — 고른 회사(cli.json ws) → 하나뿐이면 그 회사 → 대화형이면 고르기. 새로 만들지 않는다. → { id } | { reason: 'none'|'ambiguous' } */
async function existingCompany(uid) {
  const list = await ownCompanies(uid);
  const hit = list.find((c) => c.id === cfg.ws) ?? (list.length === 1 ? list[0] : null);
  if (hit) return { id: hit.id };
  if (!list.length) return { reason: 'none' };
  if (rl && process.stdin.isTTY) { const i = await choose(T.pickCompany, list.map((c) => `${termSafe(c.name)} (${c.id})`)); if (i >= 0) return { id: list[i].id }; }
  return { reason: 'ambiguous' };
}

/* ─── 에이전트 관리 — 해고·목록·카드·규칙(src/cli/agents.mjs). 저장은 앱 화면·API와 같은 함수 ─── */
/** 해고 — 앱 해고 라우트(DELETE agents/[slug])와 같은 removeAgentCard + 메신저 파견 행 분리(detachFiredCrew, 5초 상한·실패하면 다음 미러가 처리).
    분리는 토큰을 회전하지 않는 세션(readerSession — 디스크의 access token만, 만료 1분 안이면 건너뜀)으로만 한다: 회전 도중 5초 상한·process.exit로 끊기면
    새 refresh 토큰이 저장되지 않아 세션 가족째 폐기된다(분리 검수 MEDIUM, 2026-12-02 재현). 로컬(메신저 없음)·앱 모드(앱의 미러가 같은 일을 한다)는 부르지 않는다.
    고른 에이전트 기억(cli.json crews)이 해고한 에이전트면 지운다(다음 실행이 없는 에이전트를 고르지 않게). 반환 { ok, slug? }. */
async function fireCmd(ws, want, { yes = false, chat = false } = {}) {
  const { fireAgent } = await import('../src/cli/agents.mjs');
  const detach = localMode || appShared ? null : async (w, slug) => {
    const [{ detachFiredCrew, makeDb }, { readerSession }] = await Promise.all([import('../src/gateway/msgr.mjs'), import('../src/cli/company-name.mjs')]);
    const session = async () => { const r = await readerSession(); return r ? { uid: r.uid, db: makeDb(r.client) } : null; };
    let timer; await Promise.race([detachFiredCrew(w, slug, { session, log: () => {} }), new Promise((r) => { timer = setTimeout(r, 5000); })]).finally(() => clearTimeout(timer));
  };
  const r = await fireAgent(ws, want, { yes, canAsk: !!rl && !!process.stdin.isTTY, ask, T, detach, usage: chat ? T.ag.fireUsageChat : T.ag.fireUsage });
  if (r.ok) {
    if (cfg.crews?.[ws] === r.slug) { const { [ws]: _gone, ...keep } = cfg.crews; cfg.crews = keep; writeConfig({ crews: keep }); }
    if (!localMode) console.log(T.ag.firedSync);
  }
  return r;
}
/** 에이전트 명령의 회사 — 이름 바꾸기와 같은 existingCompany(새로 만들지 않는다). 대화형·한 번 실행처럼 실행 담당은 맡지 않는다. */
async function agentCompany() {
  process.env.ARGO_NO_LEADER = '1';
  const s = await identity({ interactive: false });
  const co = await existingCompany(s.user.id);
  if (!co.id) { console.error(co.reason === 'ambiguous' ? T.ag.pickCompany : T.noCompany); process.exit(1); }
  return co.id;
}

/* ─── 크루와 대화 — 앱 채팅 라우트와 같은 기록 순서(beginTurn → chat → appendTurn)라 앱에서도 같은 대화가 보인다 ─── */
const color = !!process.stdout.isTTY && !process.env.NO_COLOR;
const { bold, dim } = style(color);
const cols = () => process.stdout.columns || 80;
/** 크루 답을 문단 단위로 흘려 보인다 — 턴 상태의 partial(크루가 이미 말한 텍스트)을 따라가고, 끝나면 남은 부분만 붙인다. */
function checkAppUpdated() { // 앱 업데이트로 번들 파일이 바뀌었는데 이 프로세스는 옛 모듈로 돈다 — 지연 import가 새 버전 파일을 읽어 두 버전이 섞이기 전에 멈춘다
  if (appShared && appVersionChanged(REPO, startVersion)) { console.error(T.appUpdated); process.exit(1); }
}
async function turn(ws, crew, message, sessionId) {
  checkAppUpdated();
  const { chat } = await import('../src/chat.mjs');
  const { beginTurn, appendTurn } = await import('../src/thread.mjs');
  const { getTurnStatus } = await import('../src/turn-status.mjs');
  const { turnAbortedError } = await import('../src/turn-abort.mjs');
  const { paths } = await import('../src/workspace.mjs');
  // 앱 폴더를 같이 쓴다 — 앱이 같은 크루의 턴을 진행 중이면(신선한 상태 파일) 같은 sessionId를 동시에 이어 쓰지 않도록 시작하지 않는다(검토 M-b ③, 시작 때 한 번 확인)
  if (appShared && await getTurnStatus(ws, crew.slug).catch(() => null)) throw Object.assign(new Error(T.appBusy(crew.name)), { appBusy: true });
  // 신호 처리기(abandonTurn)가 이 턴을 보도록 기록 **전에** 등록한다. 기록 뒤에 등록하면 "답 대기" 줄은 파일에 있는데 처리기는 진행 중 턴이
  // 없다고 보고 바로 끝내, 앱 화면에 "답 대기"가 남았다(CI macOS 10/6 — 파일 잠금 해제가 느린 사이에 신호가 온 경우, 지연 주입으로 재현).
  const begun = beginTurn(ws, crew.slug, { userMsg: message }).catch(() => null);
  current = { ws, slug: crew.slug, turnId: null, userMsg: message, stopping: false, begun };
  const turnId = current.turnId = await begun;
  const tty = !!process.stdout.isTTY; const t0 = Date.now();
  let printed = ''; let statusShown = false;
  const clearStatus = () => { if (statusShown) { process.stdout.write('\r\x1b[2K'); statusShown = false; } };
  const say = (text) => {
    clearStatus();
    if (!printed) process.stdout.write(`\n  ${bold(crew.name)}\n`);
    process.stdout.write(text.split('\n').map((l) => `  ${l}`).join('\n'));
  };
  const draw = (detail) => {
    if (!tty) return;
    const sec = Math.round((Date.now() - t0) / 1000);
    const what = current?.stopping ? T.stopping : `${T.working}${detail ? ` — ${detail}` : '…'}`;
    process.stdout.write(`\r\x1b[2K${dim(fit(`  ${crew.name} · ${what}  (${sec}s · ${T.stopHint})`, cols()))}`); statusShown = true;
  };
  const tick = setInterval(async () => {
    const st = await getTurnStatus(ws, crew.slug).catch(() => null);
    const partial = st?.partial ?? '';
    if (partial.length > printed.length && partial.startsWith(printed)) { say(partial.slice(printed.length)); printed = partial; process.stdout.write('\n'); }
    draw(st?.detail ?? ''); // stage는 앱이 번역하는 코드라 내보이지 않는다
  }, 800);
  draw('');
  try {
    if (current.stopping) throw turnAbortedError(); // 기록하는 사이에 신호·Ctrl+C가 왔다 — 턴을 시작하지 않고 중단으로 마무리(일반 Ctrl+C 중단과 같은 기록, 검수 #842 LOW-2)
    const t = await chat(ws, crew.slug, message, sessionId, { ...(turnId ? { abortTag: turnId } : {}), sessionChain: { blocked: true } }); // 세션 메시지는 싣지 않는다 — 이 프로세스는 턴 뒤 곧 끝나 답을 받을 수 없다(보낸 기다림이 고아가 된다)
    const handover = t.handover ? { rel: relative(paths(ws).vault, t.handover.file), linked: t.handover.linked } : null;
    await appendTurn(ws, crew.slug, { turnId, userMsg: message, reply: t.reply, handover, sessionId: t.sessionId, steerFailed: t.steerFailed, artifacts: t.artifacts, fellBack: t.fellBack, modelFallback: t.modelFallback });
    clearInterval(tick);
    const reply = String(t.reply ?? '');
    let same = 0; while (same < printed.length && same < reply.length && printed[same] === reply[same]) same++;
    const rest = reply.slice(same).replace(/^\n+/, '');
    if (rest) say(rest);
    clearStatus(); process.stdout.write('\n\n');
    return t;
  } catch (e) {
    clearInterval(tick); clearStatus();
    await appendTurn(ws, crew.slug, { turnId, userMsg: message, failed: String(e?.message || e), aborted: !!e?.aborted, failedCode: e?.failCode ?? null }).catch(() => {});
    throw e;
  } finally { clearInterval(tick); current = null; }
}
/** 터미널이 닫히거나(SIGHUP) 종료 신호(SIGTERM)를 받으면 진행 중이던 턴을 중단 기록으로 마무리한다 — 앱은 실행 중에 이런 고아 턴을 정리하지 않는다
    (고아 턴 정리는 앱 부팅 때와 130초 뒤 한 번뿐, 이 프로세스가 뜬 뒤 받은 지시는 건너뛴다 — 검토 L-a). 앱 화면에 "답 대기"가 앱을 재시작할 때까지 남는 것을 막는다.
    Ctrl+C와 같은 경로(interruptTurn → turn()의 catch가 aborted로 기록)를 타고, 3초 안에 안 끝나면 직접 기록한다. */
async function abandonTurn() {
  const c = current; if (!c) return;
  c.stopping = true;
  if (c.turnId == null) c.turnId = await c.begun; // 아직 "답 대기" 줄을 쓰는 중 — 다 쓴 뒤에 그 줄을 마무리한다
  try { const { interruptTurn } = await import('../src/turn-abort.mjs'); interruptTurn(c.ws, c.slug, { tag: c.turnId }).catch(() => {}); } catch { /* 아래 직접 기록 */ }
  for (let i = 0; i < 60 && current === c; i++) await new Promise((r) => setTimeout(r, 50));
  if (current === c) { try { const { appendTurn } = await import('../src/thread.mjs'); await appendTurn(c.ws, c.slug, { turnId: c.turnId, userMsg: c.userMsg, failed: T.interrupted, aborted: true }); } catch { /* 베스트에포트 */ } }
}
for (const [sig, code] of [['SIGHUP', 129], ['SIGTERM', 143]]) process.on(sig, () => { process.exitCode = code; abandonTurn().finally(() => process.exit(code)); }); // exitCode를 먼저 — 턴이 끝나며 한 번 실행 경로가 먼저 process.exit(exitCode ?? 0)을 부른다
/** argo chat <크루> [지시] — 한 번 실행하거나(지시 있음) 간단히 이어서 대화 */
async function chatLoop(ws, crew, first) {
  const { loadThread } = await import('../src/thread.mjs');
  let sid = (await loadThread(ws, crew.slug)).sessionId ?? null;
  let msg = first;
  if (!msg) console.log(T.chatHint);
  for (;;) {
    if (!msg) msg = await ask('› ');
    if (!msg || parseInput(msg).kind === 'quit') return;
    try { const t = await turn(ws, crew, msg, sid); sid = t.sessionId ?? sid; }
    catch (e) { console.error(e?.aborted ? T.stopped : T.failed(String(e?.message || e).slice(0, 400))); if (first && !process.exitCode) process.exitCode = 1; } // 한 번 실행의 실패는 1 — 스크립트가 알 수 있게. 신호로 정해진 종료 코드(130 등)는 그대로
    if (first) return;
    msg = '';
  }
}
/** 대화할 크루 — want(이름·slug) → 이 회사에서 마지막으로 대화한 크루 → 한 명뿐이면 그 크루 → 고르기. 고른 크루는 회사별로 기억한다. */
async function pickCrew(ws, want = '', { ask: forceList = false } = {}) {
  const { listAgents } = await import('../src/hub.mjs');
  const crews = await listAgents(ws);
  if (!crews.length) { console.log(T.noCrew); return null; }
  const w = want.trim().toLowerCase();
  let crew = w ? crews.find((c) => c.slug.toLowerCase() === w || String(c.name).toLowerCase() === w) : forceList ? null : crews.find((c) => c.slug === cfg.crews?.[ws]);
  if (!crew && !w && !forceList && crews.length === 1) crew = crews[0];
  if (!crew) { const i = await choose(T.crews, crews.map((c) => `${c.name}${c.role ? ` — ${c.role}` : ''}`)); crew = i >= 0 ? crews[i] : null; }
  if (crew) { cfg.crews = { ...(cfg.crews ?? {}), [ws]: crew.slug }; writeConfig({ crews: cfg.crews }); }
  return crew;
}
async function hireCrew(ws) {
  const line = await ask(T.oneLiner); if (!line) return;
  const name = await ask(T.crewName);
  const { createAgentFromPrompt } = await import('../src/persona.mjs');
  try { const a = await createAgentFromPrompt(ws, line, name ? { name } : {}); console.log(T.created(a.name)); }
  catch (e) { console.error(T.failed(String(e?.message || e).slice(0, 300))); }
}

/* ─── AI 연결 ─── */
/** 이 기기에 연결된 AI가 없으면 이 컴퓨터 로그인(host)으로 연결한다 — 키가 아니라 로그인 사용 선택이라 기기 밖으로 나가는 것이 없다.
    같은 맥의 앱은 세 러너 모두 host로 연결해 두었는데(실측 2026-09-30) CLI는 연결 정보가 기기별이라 비어 "러너 없음"으로 멈췄다. 반환: 안내 문구 또는 ''. */
async function ensureRunners(ws) {
  const { runnerStatus } = await import('../src/runners.mjs');
  const { detectRunners } = await import('../src/runners/exec.mjs');
  const st = await runnerStatus(ws);
  const ids = hostAutoConnect(st, await detectRunners().catch(() => ({})));
  if (ids.length) {
    const { saveRunnerCred } = await import('../src/runners/creds.mjs');
    for (const id of ids) await saveRunnerCred(ws, id, 'host', 'host');
    return T.hostAuto(ids.map((id) => st[id]?.name ?? id).join('·'));
  }
  return Object.values(st).some((v) => v?.company?.connected) ? '' : T.noRunner;
}
async function runnersMenu(ws) {
  const { runnerStatus } = await import('../src/runners.mjs');
  const { RUNNER_AUTH, visibleRunnerIds } = await import('../src/runners/catalog.mjs');
  const { saveRunnerCred, verifyRunnerCred } = await import('../src/runners/creds.mjs');
  const st = await runnerStatus(ws);
  const ids = visibleRunnerIds().filter((id) => RUNNER_AUTH[id]);
  const i = await choose(T.runners, ids.map((id) => `${st[id]?.name ?? id} — ${st[id]?.company?.connected ? T.connected : T.notConnected}`));
  if (i < 0) return;
  const id = ids[i]; const meta = RUNNER_AUTH[id];
  const methods = [...meta.methods.filter((m) => m === 'apikey' || (m === 'oauth' && meta.oauthPasteable)), ...(st[id]?.hostUsable ? ['host'] : [])];
  const m = methods.length > 1 ? methods[await choose(T.method, methods.map((x) => (x === 'host' ? T.hostLogin : x === 'oauth' ? `OAuth ${meta.oauthEnv ?? ''}`.trim() : 'API key')))] : methods[0];
  if (!m) return;
  if (m === 'host') { await saveRunnerCred(ws, id, 'host', 'host'); console.log(T.saved); return; }
  if (meta.keyUrl) console.log(meta.keyUrl);
  const value = await askSecret(T.secret); if (!value) return;
  console.log(T.verifying);
  const v = await verifyRunnerCred(id, m, value).catch(() => ({ ok: false }));
  if (!v?.ok) { console.error(T.invalid); return; }
  await saveRunnerCred(ws, id, m, value); console.log(T.saved); // 값은 출력하지 않는다
}

/* ─── 브라우저 준비 — 크루 전용 프로필 원칙 유지. 없으면 헤드리스 Chrome을 ~/.argo/browsers에 받는다 ─── */
async function browserMenu({ interactive }) {
  const { findChrome } = await import('../src/engine/browser-tools.mjs');
  const { detectEgoBrowser } = await import('../src/engine/ego-browser-provider.mjs');
  if (process.env.ARGO_BROWSER_HEADLESS === '1') console.log(T.headless);
  if ((await detectEgoBrowser({ timeoutMs: 3000 }).catch(() => ({}))).available) console.log(T.egoSeen);
  if (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['aside'], { stdio: 'ignore' }).status === 0) console.log(T.asideSeen);
  const found = findChrome(process.env);
  if (found) { console.log(T.browserFound(found)); return; }
  console.log(T.browserNone);
  if (!interactive || !/^y/i.test(await ask(T.browserInstall))) return;
  console.log(T.browserInstalling);
  const dir = join(cliHome(), 'browsers');
  const r = spawnSync('npx', ['-y', '@puppeteer/browsers', 'install', 'chrome-headless-shell@stable', '--path', dir], { encoding: 'utf8' });
  const path = String(r.stdout ?? '').trim().split('\n').pop()?.split(' ').slice(1).join(' ');
  if (r.status !== 0 || !path || !existsSync(path)) { console.error(T.browserFail(String(r.stderr || r.stdout || '').trim().slice(-300))); return; }
  writeConfig({ chromePath: path }); process.env.ARGO_CHROME_PATH = path; console.log(T.browserInstalled(path));
}

/* ─── 상주 ─── */
async function runResident({ prefer = true, standby = false } = {}) {
  const s = await requireSession({ interactive: false });
  // 실행 담당 역할(src/lease-role.mjs) — 우선(기본)·일반(--no-prefer)·예비(--standby). 셸에 남은 값이 역할을 바꾸지 않게 셋 다 여기서 정한다.
  if (standby) { process.env.ARGO_STANDBY_LEADER = '1'; delete process.env.ARGO_PREFER_LEADER; }
  else { delete process.env.ARGO_STANDBY_LEADER; if (prefer) process.env.ARGO_PREFER_LEADER = '1'; else delete process.env.ARGO_PREFER_LEADER; }
  delete process.env.ARGO_NO_LEADER;
  // 회사를 고르지 않는다 — 없으면 동기화가 클라우드에서 찾아오고, 게이트웨이는 이 계정의 모든 회사를 맡는다(앱 서버와 같다)
  const startList = await ownCompanies(s.user.id);
  const ws = startList.map((c) => termSafe(c.name)).join(', '); // 회사 이름은 다른 기기에서 올 수 있다 — 제어 문자 제거
  await import('../instrumentation-node.mjs'); // 앱 서버가 켜질 때와 같은 순서 — 스케줄러·게이트웨이(메신저·텔레그램·스캐폴드 백필)·동기화·고아 턴 정리
  console.log(T.running(standby ? 'standby' : prefer ? 'preferred' : 'normal'));
  console.log(ws ? T.runCompanies(ws) : T.runLoading);
  // 자동 업데이트(src/cli/update.mjs) — 데스크톱 셸과 같은 정책: 시작 10분 뒤·6시간마다 확인, 작업 중이면 미룸, ARGO_AUTO_UPDATE=0·~/.argo/auto-update-off로 끔.
  // 작업 중 여부는 /api/app-busy와 같은 셋(실행 등록부·단발 실행·신선한 턴 상태 파일). 실패해도 상주는 그대로 돈다.
  try {
    const { startAutoUpdate } = await import('../src/cli/update.mjs');
    const { activeTurnCount, activeOneShotCount } = await import('../src/turn-abort.mjs');
    const { freshTurnStatusCount } = await import('../src/turn-status.mjs');
    startAutoUpdate({ appDir: REPO, current: readAppVersion(REPO), msg: T.upd, spawnSync, busy: async () => activeTurnCount() + activeOneShotCount() + await freshTurnStatusCount().catch(() => 0) > 0 });
  } catch (e) { console.log(T.upd.autoCheckFailed(String(e?.message || e).slice(0, 200), 360)); }
  if (ws) void orgLines(startList).then((ls) => ls.forEach((l) => console.log(l))); // 회사가 보일 때 한 번만(읽기 1건, 3초 상한) — 기다리지 않는다(감시·종료 처리 등록을 막지 않게)
  // 회사·실행 담당은 동기화·리스 판정 뒤의 실제 결과로 알린다 — 메모리 값(leaseCheck)과 이 기기 폴더의 회사 목록만 읽는다(요청·쓰기 없음).
  // 회사는 처음 보일 때 한 번, 실행 담당은 처음 정해질 때와 바뀔 때만 한 줄씩.
  const { leaseCheck, isCloudLeader, LEASE_TTL_MS } = await import('../src/sync.mjs');
  const { getDeviceId } = await import('../src/workspace.mjs');
  const { runRoleState, roleChanged } = await import('../src/cli/run-notice.mjs');
  let me = null; let shownWs = !!ws; let shownRole = null; let busy = false; let wsTries = 0;
  const watch = setInterval(async () => {
    if (busy) return; busy = true;
    try {
      me ??= await getDeviceId();
      // 회사 목록은 이 기기 폴더만 읽는다 — 10분(300번) 안에 안 보이면 더 보지 않는다(회사가 없는 계정이 상주 내내 폴더를 읽지 않게, 분리 검수 L5)
      if (!shownWs && wsTries++ < 300) { const got = await ownCompanies(s.user.id); const names = got.map((c) => termSafe(c.name)).join(', '); if (names) { shownWs = true; console.log(T.runLoaded(names)); for (const l of await orgLines(got)) console.log(l); } }
      const now = Date.now();
      const next = runRoleState({ ...leaseCheck(), active: isCloudLeader(now) }, me, now, LEASE_TTL_MS);
      if (roleChanged(shownRole, next)) { shownRole = next; console.log(next.kind === 'other' ? T.runRole.other(next.holder) : T.runRole[next.kind]); }
    } catch { /* 안내만 — 실패해도 상주에는 영향 없음 */ } finally { busy = false; }
  }, 2000);
  watch.unref?.();
  const stop = () => process.exit(0);
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

/* ─── 서비스 등록(argo run 상주) — 사용자 권한만. 로그 위치는 기존 상주와 따로 ─── */
function service(action, flags = []) {
  if (appShared && action === 'install') { console.error(T.appNoRun); process.exit(1); } // 앱이 이미 상주한다 — 같은 기기 id로 둘이 뜨면 리스 판정이 양쪽 다 내 것이 된다
  const node = process.execPath; const bin = fileURLToPath(import.meta.url);
  const args = runArgs(flags); // 상주 실행 인자 — 역할(--standby·--no-prefer)을 유닛·plist에 그대로 넣는다(재설치·업데이트는 이 파일을 그대로 쓴다)
  const role = args.includes('--standby') ? 'standby' : args.includes('--no-prefer') ? 'normal' : 'preferred';
  const env = { ARGO_ROOT: process.env.ARGO_ROOT ?? '', ...(cfg.lang ? { LANG: cfg.lang === 'en' ? 'en_US.UTF-8' : 'ko_KR.UTF-8' } : {}) };
  if (process.platform === 'linux') {
    const f = join(homedir(), '.config', 'systemd', 'user', 'argo-cli.service');
    const user = process.env.USER || userInfo().username;
    if (action === 'install') {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, systemdUnit({ node, bin, env, args }));
      // linger — 로그아웃·재부팅 뒤에도 사용자 서비스를 유지한다. 내 계정이라도 SSH 셸에서는 보통 관리자 권한(polkit)이 필요해 실패한다:
      // 조용히 넘어가면 로그아웃하는 순간 상주가 꺼진다(VPS crew 계정 실측 2026-10-08: linger 꺼짐). 꺼져 있고 켤 수 없으면 관리자 명령을 안내한다.
      // linger가 꺼진 헤드리스 셸에는 user bus도 없어 등록 자체가 안 된다(VPS 0.1.100 설치 2026-10-10) — 그때는 linger 명령 한 줄로 안내한다(src/cli/service.mjs).
      const r = installLinuxUserService({ user, uid: process.getuid(), sh: (c, a, o = {}) => spawnSync(c, a, { encoding: 'utf8', ...o }), exists: existsSync });
      if (!r.ok) { console.error(r.linger ? T.svcNoBus(user) : T.svcNeedLinger(user)); return false; }
      console.log(T.svcDone(f)); console.log(T.svcRole[role]);
      if (!r.linger) console.log(T.svcLinger(user));
      return;
    }
    const busEnv = userBusEnv(process.env, process.getuid(), existsSync); // su·sudo 셸에서도 linger로 떠 있는 사용자 systemd에 닿게
    if (action === 'uninstall') { spawnSync('systemctl', ['--user', 'disable', '--now', 'argo-cli.service'], { stdio: 'inherit', env: busEnv }); rmSync(f, { force: true }); return console.log(T.svcRemoved); }
    return existsSync(f) ? spawnSync('systemctl', ['--user', 'status', '--no-pager', 'argo-cli.service'], { stdio: 'inherit', env: busEnv }) : console.log(T.svcNone);
  }
  if (process.platform === 'darwin') {
    const label = 'com.beyondworks.argo-cli'; const f = join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
    const log = join(homedir(), 'Library', 'Logs', 'argo-cli.log');
    if (action === 'install') {
      writeFileSync(f, launchdPlist({ label, node, bin, env, log, args }));
      spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' });
      spawnSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, f], { stdio: 'inherit' });
      console.log(T.svcDone(f)); return console.log(T.svcRole[role]);
    }
    if (action === 'uninstall') { spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${label}`], { stdio: 'ignore' }); rmSync(f, { force: true }); return console.log(T.svcRemoved); }
    return existsSync(f) ? spawnSync('launchctl', ['print', `gui/${process.getuid()}/${label}`], { stdio: 'inherit' }) : console.log(T.svcNone);
  }
  console.log(T.svcWin);
}

async function status() {
  const s = localMode ? { user: { id: 'local', email: T.localLabel } } : await currentSession();
  const { getDeviceId, paths } = await import('../src/workspace.mjs');
  const list = s ? await ownCompanies(s.user.id) : [];
  const companies = s ? list.map((c) => `${termSafe(c.name)} (${c.id})`).join(', ') || (localMode ? '-' : T.statusNoCompany) : '-';
  // 크기 초과로 동기화하지 않는 파일 — 상주(argo run·앱)와 다른 프로세스라 메모리 상태를 못 본다. 마지막 사이클이 남긴 .sync-state.json의 oversize를 읽는다(src/sync.mjs SYNC_MAX_OBJECT_BYTES)
  const oversize = list.flatMap((c) => {
    try {
      const o = JSON.parse(readFileSync(join(paths(c.id).root, '.sync-state.json'), 'utf8'))?.oversize;
      return o?.n ? [T.statusOversize(termSafe(c.name), o.n, (o.rels ?? []).map(termSafe).join(', ') + (o.n > (o.rels ?? []).length ? ' …' : ''), Math.floor((o.limit ?? 50 * 2 ** 20) / 2 ** 20))] : [];
    } catch { return []; } // 동기화한 적 없음·읽기 실패 — 줄 없음
  });
  const orgs = s ? await orgLines(list) : []; // 회사 옆 메신저 조직(읽기 1건) — 이름이 다르면 rename 안내
  console.log([T.status({ email: s?.user?.email, root: process.env.ARGO_ROOT, companies, device: await getDeviceId() }), ...orgs, ...oversize].join('\n').split('\n').map((l) => `  ${l}`).join('\n')); // 대화 화면 줄과 같은 들여쓰기
}

/* ─── 입구 — 대화 화면 ─── */
async function interactive() {
  let chosenAccount = false;
  if (!rl || !process.stdout.isTTY) { console.error(T.noTty); process.exit(1); }
  // 처음 실행 — 계정/이 컴퓨터에서만을 고른다(앱 로그인 화면의 "로컬로 시작"과 같은 선택). 공개 설정이 없는 빌드는 로컬뿐.
  if (!cliMode(cfg)) {
    const canAccount = !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    let i = canAccount ? -1 : 1;
    while (i < 0) i = await choose(T.modeAsk, T.modes); // 잘못 친 번호로 모드가 정해지지 않게 다시 묻는다
    // 앱 모드의 "계정"은 로그인에 성공한 뒤에만 저장한다(거절당하면 다음 실행에서 다시 고른다, MEDIUM-2). 폴더는 이미 앱 폴더라 먼저 저장할 이유가 없다.
    if (appShared && i === 0) chosenAccount = true; else setMode(i === 0 ? 'account' : 'local');
  }
  process.env.ARGO_NO_LEADER = '1'; // 대화 화면은 동기화만 — 실행 담당(메신저·루틴)은 맡지 않는다(argo run·/serve가 맡는다)
  // 코어 진단 로그("[argo] 동기화 시작…")는 대화 사이에 끼지 않게 ~/.argo/cli.log로(실측: 배너 위에 떴다). 1MB 넘으면 한 번 교체 — 쌓이기만 하지 않게.
  const { appendFileSync, statSync, renameSync, mkdirSync: mk } = await import('node:fs');
  const logFile = join(cliHome(), 'cli.log');
  try { mk(cliHome(), { recursive: true }); if (statSync(logFile).size > 1_000_000) renameSync(logFile, `${logFile}.1`); } catch { /* 없음 */ }
  for (const k of ['log', 'warn', 'error']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { if (!isCoreLog(a[0])) return orig(...a); try { appendFileSync(logFile, `${new Date().toISOString()} ${k} ${a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ')}\n`, { mode: 0o600 }); } catch { /* 로그 실패는 무시 */ } };
  }
  const s = await identity({ interactive: true });
  if (chosenAccount) setMode('account'); // 로그인(또는 앱 계정 세션)에 성공했다
  const ws = await pickCompany(s.user.id, { interactive: true });
  const { ensureSync } = await import('../src/sync.mjs'); ensureSync(); // 여기서 한 대화가 앱에도 보이게
  const { readFileSync } = await import('node:fs');
  const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
  const company = (await ownCompanies(s.user.id)).find((c) => c.id === ws);
  console.log(`\n${banner({ cols: cols(), version, color }).join('\n')}\n`);
  console.log(dim(`  ${localMode ? T.localLabel : s.user.email ?? ''} · ${termSafe(company?.name ?? ws)}`));
  // 이 기기에 연결된 AI가 없으면 먼저 알린다 — 연결 정보는 기기마다 따로(클라우드 미동기, 유건 지시 2026-08-29)
  try { const note = await ensureRunners(ws); if (note) console.log(`  ${dim(note)}\n`); }
  catch { /* 안내일 뿐 — 실패해도 대화는 연다(턴이 /ai를 안내한다) */ }
  let crew = await pickCrew(ws);
  const showCrew = () => console.log(`  ${crew ? T.talkingTo(bold(crew.name)) : T.noCrew}   ${dim(`·  ${T.headHint}`)}\n`);
  showCrew();
  const { loadThread, resetThread } = await import('../src/thread.mjs');
  const { interruptTurn } = await import('../src/turn-abort.mjs');
  let sid = crew ? (await loadThread(ws, crew.slug)).sessionId ?? null : null;
  const queue = [];
  onSigint = () => {
    // 순서는 Claude Code와 같다 — 친 글자가 있으면 그 줄만 지운다(답하는 중에도: 입력을 지우려다 턴을 멈추지 않게, 실측)
    if (rl.line) { rl.write(null, { ctrl: true, name: 'e' }); rl.write(null, { ctrl: true, name: 'u' }); return; }
    if (current) { // 답하는 중 — 그 턴만 멈춘다(앱의 멈춤과 같은 경로)
      if (!current.stopping) { current.stopping = true; interruptTurn(current.ws, current.slug, { tag: current.turnId }).catch(() => {}); }
      return;
    }
    process.stdout.write(`\n  ${dim(T.quitHint)}\n`); rl.prompt();
  };
  onQueuedLine = (raw) => { const l = unpaste(raw); // 입력 대기가 없을 때 친 줄 — 턴 사이 틈 포함(실측: 턴 실행 여부로 거르면 틈에 친 exit가 사라졌다).
    // 대기 중(question)일 때는 readline이 'line'을 내지 않는다(실측) — 두 번 처리되지 않는다.
    if (!l.trim()) return;
    queue.push(l); process.stdout.write(`\r\x1b[2K${dim(fit(`  › ${l.trim().replace(/\n/g, ' ⏎ ')}  (${T.queued})`, cols()))}\n`);
  };
  for (;;) {
    muted = false;
    const line = queue.length ? queue.shift() : await ask('› ');
    const p = parseInput(line);
    if (p.kind === 'empty') continue;
    if (p.kind === 'quit') { rl?.close(); process.exit(0); }
    if (p.kind === 'unknown') { console.log(`  ${dim(T.unknownCmd(p.name))}\n`); continue; }
    checkAppUpdated();
    if (p.kind === 'command') {
      if (p.name === 'help') { console.log(''); for (const [k, d] of T.help) console.log(`  ${k}${' '.repeat(Math.max(1, 15 - termWidth(k)))}${dim(d)}`); console.log(''); }
      else if (p.name === 'agent') { const c = await pickCrew(ws, p.arg, { ask: !p.arg }); if (c) { crew = c; sid = (await loadThread(ws, crew.slug)).sessionId ?? null; } showCrew(); } // 옛 /crew도 parseInput이 'agent'로 읽는다(legacy-terms OLD_CLI_COMMANDS)
      else if (p.name === 'new') { if (crew) { await resetThread(ws, crew.slug); sid = null; console.log(`  ${dim(T.newDone)}\n`); } }
      else if (p.name === 'hire') await hireCrew(ws);
      else if (p.name === 'fire') { // 해고 — 이름을 다시 쳐야 한다. 지금 대화 상대를 해고했으면 남은 에이전트로 바꾼다(없으면 /hire 안내)
        let r = { ok: false };
        try { r = await fireCmd(ws, p.arg, { chat: true }); } catch (e) { console.log(`  ${T.failed(String(e?.message || e).slice(0, 300))}`); }
        if (r.ok && crew?.slug === r.slug) { console.log(`  ${T.ag.firedCurrent}`); crew = await pickCrew(ws); sid = crew ? (await loadThread(ws, crew.slug)).sessionId ?? null : null; showCrew(); }
        else console.log('');
      }
      else if (p.name === 'ai') await runnersMenu(ws);
      else if (p.name === 'browser') await browserMenu({ interactive: true });
      else if (p.name === 'status') await status();
      else if (p.name === 'rename') { await renameCmd(ws, p.arg).catch((e) => console.log(`  ${T.failed(String(e?.message || e).slice(0, 300))}`)); console.log(''); } // 실패해도 대화는 이어 간다
      else if (p.name === 'serve' && appShared) console.log(`  ${T.appNoRun}\n`);
      else if (p.name === 'serve' && localMode) console.log(`  ${T.localNoServe}\n`);
      else if (p.name === 'serve') { console.log(T.serveStart); onSigint = null; onQueuedLine = null; rl?.close(); rl = null; await runResident(); return; }
      continue;
    }
    if (!crew) { console.log(T.noCrew); continue; }
    muted = true; // 답하는 중 입력 반향을 막는다 — 친 줄은 대기열로 받는다(onQueuedLine)
    try { const t = await turn(ws, crew, p.text, sid); sid = t.sessionId ?? sid; }
    catch (e) { console.log(e?.aborted ? `  ${dim(T.stopped)}\n` : `  ${T.failed(cliHintText(String(e?.message || e).slice(0, 400)))}\n`); }
    finally { muted = false; }
  }
}

try {
  if (cmd === '') await interactive();
  else if (cmd === 'run') { if (appShared) { console.error(T.appNoRun); process.exit(1); } if (localMode) { console.error(T.localNoServe); process.exit(1); } rl?.close(); await runResident({ prefer: !rest.includes('--no-prefer'), standby: rest.includes('--standby') }); }
  else if (cmd === 'login') {
    // 로그인은 계정 폴더에 — 앱 폴더에 세션을 쓰지 않는다. 앱 모드는 폴더가 이미 앱 폴더라 로그인 **성공 뒤에만** 모드를 저장한다:
    // 앞서 저장하면 앱이 실행 중이라 거절당한 게스트 사용자가 status·chat·login 모두 막혀 빠져나갈 길이 없다(독립 검수 #800 MEDIUM-2).
    if (localMode && !appShared) setMode('account');
    await login();
    if (appShared && cfg.mode !== 'account') setMode('account');
    process.exit(0);
  }
  else if (cmd === '--version' || cmd === '-v' || cmd === 'version') { console.log(`argo ${readAppVersion(REPO) ?? '?'}`); process.exit(0); }
  else if (cmd === 'status') { await status(); process.exit(0); }
  else if (cmd === 'rename') { // 회사 이름 바꾸기 — company.json만(src/cli/company-name.mjs). 회사를 새로 만들지 않는다
    const name = rest.join(' ').trim();
    if (!name) { console.error(T.renameUsage); process.exit(1); }
    const s = await identity({ interactive: false });
    const co = await existingCompany(s.user.id);
    if (!co.id) { console.error(co.reason === 'ambiguous' ? T.renamePick : T.noCompany); process.exit(1); }
    process.exit((await renameCmd(co.id, name)) ? 0 : 1);
  }
  else if (cmd === 'agents') { // 에이전트 목록 — 앱 목록과 같은 scanAgents(src/cli/agents.mjs)
    const ws = await agentCompany();
    const { listAgentsCmd } = await import('../src/cli/agents.mjs');
    process.exit((await listAgentsCmd(ws, { T })) ? 0 : 1);
  }
  else if (cmd === 'agent') { // 카드 보기 · 일하는 방식 규칙 더하기·지우기(setAgentRules — 카드 화면 규칙 편집기와 같은 함수)
    const [want, sub, action, ...words] = rest;
    if (!want || (sub && sub !== 'rule')) { console.error(sub ? T.ag.ruleUsage : T.ag.agentUsage); process.exit(1); }
    const ws = await agentCompany();
    const { showAgent, ruleCmd } = await import('../src/cli/agents.mjs');
    process.exit((sub ? await ruleCmd(ws, want, action, words.join(' '), { T }) : await showAgent(ws, want, { T })) ? 0 : 1);
  }
  else if (cmd === 'fire') { // 해고 — 대화형이면 이름을 다시 치고, 물을 수 없으면(스크립트) --yes가 있어야 한다
    const yes = rest.includes('--yes') || rest.includes('-y');
    const want = rest.filter((a) => a !== '--yes' && a !== '-y').join(' ').trim();
    if (!want) { console.error(T.ag.fireUsage); process.exit(1); }
    const ws = await agentCompany();
    process.exit((await fireCmd(ws, want, { yes })).ok ? 0 : 1);
  }
  else if (cmd === 'browser') { await browserMenu({ interactive: !!rl }); process.exit(0); }
  else if (cmd === 'service') { process.exit(service(rest[0] ?? 'status', rest.slice(1)) === false ? 1 : 0); }
  else if (cmd === 'runner') { // 러너 실행기 개별 업데이트 — 앱을 업데이트하지 않고 CLI만
    const { runnerCmd } = await import('../src/cli/runner.mjs');
    process.exit((await runnerCmd(rest, { lang, company: agentCompany })) ? 0 : 1);
  }
  else if (cmd === 'update') { // 최신 버전 확인·설치 — 설치는 그 설치 방식의 공식 설치 스크립트를 다시 실행한다(src/cli/update.mjs)
    if (rest.some((a) => a !== '--check')) { console.log(T.usage); process.exit(1); }
    const { runUpdate } = await import('../src/cli/update.mjs');
    process.exit(await runUpdate({ appDir: REPO, current: readAppVersion(REPO), check: rest.includes('--check'), msg: T.upd, spawnSync }));
  }
  else if (cmd === 'uninstall') { // 단독 설치(install.sh·install.ps1)가 만든 것만 지운다 — 데이터는 남긴다(src/cli/uninstall.mjs)
    const { uninstallStandalone, WIN_UNINSTALL_EXIT } = await import('../src/cli/uninstall.mjs');
    const r = uninstallStandalone({ appDir: REPO });
    if (!r.ok) { console.error(r.reason === 'service' ? T.uninstallService(r.file) : T.uninstallNot); process.exit(1); }
    if (!r.pending) { console.log(T.uninstalled(r.removed)); process.exit(0); }
    // 윈도우: argo.cmd가 이 종료 코드를 보고 node가 끝난 뒤 제거 스크립트를 실행한다. argo.cmd 없이 직접 실행했으면 명령을 안내한다.
    if (process.env.ARGO_CLI_SHIM === 'cmd') { console.log(T.uninstallPending(r.removed)); process.exit(WIN_UNINSTALL_EXIT); }
    console.log(T.uninstallManual(r.script)); process.exit(0);
  }
  else if (cmd === 'chat') {
    process.env.ARGO_NO_LEADER = '1';
    const s = await identity({ interactive: false });
    const ws = await pickCompany(s.user.id, { interactive: !!rl });
    const { listAgents } = await import('../src/hub.mjs');
    const want = rest[0]; const crews = await listAgents(ws); const crew = crews.find((c) => c.slug === want || c.name === want);
    if (!crew) { // 이름을 틀리게 쓴 것과 에이전트가 아예 없는 것을 구분한다(전에는 둘 다 "에이전트가 없습니다"였다) — 종료 코드는 1 그대로
      if (!crews.length) console.error(T.noCrew);
      else {
        console.error(want ? T.noSuchAgent(want, similarAgents(want, crews).map((c) => (c.name && c.name !== c.slug ? `${c.slug} (${c.name})` : c.slug))) : T.chatNoName);
        console.error(T.agentListHint);
      }
      process.exit(1);
    }
    await ensureRunners(ws).then((n) => n && console.error(n)).catch(() => {});
    await chatLoop(ws, crew, rest.slice(1).join(' '));
    process.exit(process.exitCode ?? 0);
  } else { console.log(T.usage); process.exit(cmd === 'help' || cmd === '--help' ? 0 : 1); }
} catch (e) {
  console.error(T.failed(String(e?.message || e)));
  process.exit(1);
}
