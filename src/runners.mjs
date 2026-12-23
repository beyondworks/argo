// 러너 — 크루의 두뇌 엔진. Claude Code(SDK)가 1급 시민이고, Codex/Gemini는 로컬 CLI의
// OAuth 로그인(구독)을 그대로 빌리는 어댑터, GLM은 Anthropic 호환 엔드포인트로 SDK를 태운다.
// 원칙: Argo가 새 API 키를 보관하지 않는다 — 이미 인증된 도구의 자격을 쓴다(BYOK/BYOA).

// ── 관심사 분리(2026-07-28): 구현은 src/runners/*.mjs 로 이동, 이 파일은 기존 62개 export를
//    그대로 내보내는 facade다(임포터 무수정). 아래 함수들만 이 파일에 남는다 — 배선 트립와이어
//    테스트(billing-gate·antigravity-runner·openrouter-runner)가 src/runners.mjs "소스 텍스트"로
//    위치를 잠그기 때문: externalExec(+agyCmd)·billedByType/isBilledRunner/billedRunnerMap·
//    runnerStatus·resolveRunner. export 표면 유실은 test/runners-facade.test.mjs가 차단한다.

import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { monthCostByRunner } from './usage.mjs'; // usage는 workspace만 의존 — 순환 없음
import { recordCodexRollout } from './runner-limits.mjs'; // 구독 잔여 한도(K91)
import { exec, exists, homeEnv, scrubServerSecrets } from './runners/shared.mjs';
import { RUNNERS, RUNNER_AUTH, hostOptInAllowed, isCliRunner, isCliTurn, pickRunner, oauthFormatError, isHiddenRunner, isRetiredRunner, isClaudeRunner } from './runners/catalog.mjs';
import { codexHome, codexCmd, importCodexAuth, recoverCodexAuth, writeCodexTurnConfig, codexEffortArgs, CODEX_LOCKUP_RE, reprovisionCodexCli, codexOutdatedError, codexPinStale, codexUnsetModel, codexAuthMode } from './runners/codex.mjs';
import { execCodexAppServer } from './runners/codex-appserver.mjs';
import { createCodexJsonReader, humanizeCodexJsonError } from './runners/codex-json.mjs';
import { geminiCmd, writeGeminiTurnSettings, geminiPrivateTurnHome } from './runners/gemini.mjs';
import { openRoots } from './workroots.mjs'; // 파일 반경 단일 진실(codex·gemini·antigravity 공유)

import { loadSecrets, credType, maskCred } from './runners/creds.mjs';
import { ensureCliPath, apiError, detectRunners, detectCacheAt, HOST_RECHECK_MS } from './runners/exec.mjs';
/** antigravity 파일 반경 인자(순수) — openRoots를 반복형 --add-dir로. (export: 회귀 테스트용 —
    검수 HIGH-1: 반경 인자 세 줄을 지워도 전 게이트가 초록이었다. 인라인 조립은 단위로 못 잠근다.) */
export const agyDirArgs = (caps, workRoots = []) => openRoots(caps, workRoots).flatMap((r) => ['--add-dir', r]);
/** agy 무인 실행의 권한 거절 표지(agy 1.5.18 실측 2026-11-28) — 모델이 터미널(command)·작업 폴더 밖 쓰기(write_file) 등
    물어봐야 하는 도구를 부르면 headless라 물어볼 수 없어 자동 거절하고, **답 없이 exit 0**으로 끝난다. 이유는 stderr 한 줄뿐이다
    (「jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.」).
    제보 2026-11-28: Gemini 4 Neon·Carbon이 출처 확인에 터미널을 쓰려다 매번 「빈 응답」(Hydrogen은 바로 답해 안 걸림). */
export const AGY_PERM_DENIED_RE = /no output produced[^\n]*?a tool required the "([A-Za-z_]+)" permission/;
/** agy 턴 권한 규칙(--settings, 이 실행에만 적용·저장 안 됨) — 회사 셸 능력을 agy에 그대로 옮긴다.
    셸 ON = command 허용(모델이 터미널을 써도 턴이 죽지 않는다). 셸 OFF = command 거부 규칙 — 거부 규칙이 있으면 agy는
    턴을 버리지 않고 모델에게 "거부됨"을 돌려줘 모델이 다른 방법으로 끝까지 답한다(실측: deny면 답함, 규칙 없으면 빈 출력).
    (export: 회귀 테스트용) */
export function agyPermSettings(caps) {
  return JSON.stringify({ permissions: caps?.shell ? { allow: ['command(*)'] } : { deny: ['command(*)'] } });
}
/** 이 agy가 --settings를 아는가 — `agy --help`에 플래그가 있는지로 본다(실행 파일별, 10분 기억 — 업데이트하면 다시 본다).
    1.5.18·1.5.19 --help에 있음 실측. 처음 생긴 판은 확인 안 함 → 모르는 판이면 넘기지 않고 예전처럼 돈다. */
const agySettingsSeen = new Map();
export const _resetAgySettingsCacheForTest = () => agySettingsSeen.clear();
export async function agySupportsSettings(file, { cwd, now = Date.now() } = {}) {
  const hit = agySettingsSeen.get(file);
  if (hit && now - hit.at < 10 * 60_000) return hit.ok;
  // 10초 상한(검수 L1 — --help가 멈춰도 턴이 상한 없이 매달리지 않게)·턴 작업 폴더에서(검수 L2 — Argo 프로세스 폴더에 부산물을 남기지 않게)
  const out = await exec(file, ['--help'], { timeout: 10_000, ...(cwd ? { cwd } : {}) }).then((r) => `${r.stdout}${r.stderr}`, (e) => `${e?.stdout ?? ''}${e?.stderr ?? ''}`);
  const ok = /(^|\s)--settings\b/m.test(out);
  agySettingsSeen.set(file, { at: now, ok });
  return ok;
}
/** 거절로 답을 못 낸 턴의 오류 — 「빈 응답」 대신 무엇이 막혔는지 알린다(ko·en 병기, agyCmd 설치 안내와 같은 형식). */
export function agyPermissionError(perm) {
  return Object.assign(new Error(`Antigravity 모델이 "${perm}" 권한이 필요한 도구를 쓰려 했는데, Argo가 부르는 무인 실행에서는 그 권한을 물어볼 수 없어 agy가 거절하고 답을 내지 않았습니다. 같은 지시를 다른 말로 다시 보내거나, 도구 없이 답하도록 요청해 주세요(터미널이면 agy를 최신으로 업데이트하면 회사 셸 설정을 따릅니다). `
    + `The Antigravity model tried a tool that needs the "${perm}" permission, which headless runs cannot grant, so agy declined and produced no answer. Rephrase the request or ask for an answer without tools.`), { code: 'agy_permission_denied', permission: perm });
}


// ── 분리 모듈 re-export — 기존 임포터·테스트가 쓰는 이름 전부(62개 표면의 나머지 57개) ──
export { isServerSecretKey, scrubServerSecrets, maskKeyLike, homeEnv, isProcessCrash, crashHint } from './runners/shared.mjs';
export {
  RUNNERS, RUNNER_AUTH, hostOptInAllowed, isCliRunner, isHiddenRunner, visibleRunnerIds, visibleRunnerNamesLine, onlyHiddenConnectedStatus, unsupportedMethodStatus, unsupportedMethodNotice,
  GLM_DEFAULT_MODEL, OPENROUTER_DEFAULT_MODEL, OPENROUTER_ONBOARD_MODEL, KIMI_DEFAULT_MODEL, DEEPSEEK_DEFAULT_MODEL, GROK_DEFAULT_MODEL,
  endpointNotFoundNotice, isEndpointNotFoundMsg,
  isOpenRouterCreditError, isOpenRouterCreditReply, isOpenRouterLimitError, isOpenRouterLimitReply,
  isSdkErrorReply, isSwallowedSdkError, runnerAuthNotice,
  pickRunner, autoRunnerOf, oauthFormatError, excludeWith, authExcludedNoRunnerMsg, isCliTurn, GEMINI_DEFAULT_MODEL, CODEX_DEFAULT_MODEL } from './runners/catalog.mjs';
export {
  provisionCodexCli, CODEX_EFFORTS, codexEffortArgs, CODEX_PIN, CODEX_LOCKUP_RE,
  importCodexAuth, recoverCodexAuth, writeCodexTurnConfig,
} from './runners/codex.mjs';

/** SDK 배관의 상표 오표기 정정 — GLM·Kimi·OpenRouter·Grok도 같은 SDK를 타서 실패 문구가
    "Claude Code returned an error result: …"로 나온다. 실제 거절 주체(러너)로 바꿔 단다
    (러너 중립성 규칙: 러너 A의 오류를 러너 B 이름으로 표시 금지. 실사고 2026-08-26: Grok의
    xAI 400이 Claude 오류로 보여 제보·진단이 통째로 엉뚱한 곳을 봤다). (export: 회귀 테스트용) */
export function scrubSdkBrand(runner, msg) {
  const raw = String(msg ?? '');
  const name = RUNNERS[runner]?.name ?? runner ?? 'AI';
  const phraseRemoved = raw.replace(/Claude Code returned an error result:?\s*/gi, '');
  // 잔여 "Claude Code" 일반 언급도 비클로드 러너면 러너명으로(2026-08-08 ponytail 스크럽 흡수 — 규칙 단일화)
  let out = !isClaudeRunner(runner) ? phraseRemoved.replace(/Claude Code/gi, name) : phraseRemoved;
  // 이름 접두는 상표 문구를 지운 경우에만 — 언어 중립 표기(이름: 원문), i18n은 상위 문구가 담당(검수 M1·L7)
  if (phraseRemoved !== raw) out = `${name}: ${out}`;
  return out === raw ? raw : out;
}

/* ── 도구 잠김(L2 자가치유) — 실행기 자체 고장(모델·자격 무관)의 공통 처리. 2026-08-25 사고로 신설:
   codex code-mode host가 잠기면 턴이 "성공"하되 셸·파일 도구만 전멸한다(제보의 형태). chat.mjs가
   toolLockup 마커를 보고 ① 재조달+1회 재시도 → ② 그래도면 러너 교체(인증 실패와 같은 계열 취급)한다. */
/** 잠김 판정 → 행동(순수). retried=재조달 재시도를 이미 했는가. (export: 회귀 테스트용) */
export function lockupAction(err, { retried = false } = {}) {
  if (!err?.toolLockup) return null;
  return retried ? 'switch' : 'reprovision-retry';
}
/** 러너별 재조달 — codex만 대상(gemini는 PR2에서 합류 예정). 반환: 실제 재조달 여부. */
export async function reprovisionRunner(runner) {
  if (runner === 'codex') return reprovisionCodexCli();
  return false;
}
const codexLockupError = () => Object.assign(new Error(
  'codex 실행기의 도구(셸·파일)가 잠겨 턴이 일을 하지 못했습니다(code-mode host 문제). '
  + 'Codex tools were locked (code-mode host issue) — the turn could not modify files.',
), { toolLockup: true });
export { provisionGeminiCli, probeGeminiOAuth, probeGeminiHostOAuth, probeGeminiSubscription } from './runners/gemini.mjs';
export {
  accountScope, loadRunnerCred, saveRunnerCred, clearRunnerCred, seedRunnerCreds,
  maskCred, normalizePastedCred, runnerCredEnv, sdkEnvFor, kimiEnv, deepseekEnv, glmEnv, verifyRunnerCred,
  loadClaudeKey, maskClaudeKey, claudeEnvFor, runnerCredType, reabsorbCodexFromHost } from './runners/creds.mjs';
export { startRunnerWebAuth, submitRunnerWebAuth, webAuthDone, startRunnerDeviceAuth, pollRunnerDeviceAuth, deviceAuthSupported } from './runners/webauth.mjs';
export { isGrokCreditError, grokCreditNotice } from './runners/grok.mjs';
export {
  apiError, detectRunners, invalidateDetectCache, HOST_RECHECK_MS, startRunnerLogin, runnerLoginStatus,
  extractSetupAuthUrl, extractSetupToken, extractSetupTokenCandidates, bundledClaudeCli,
  setupTokenStatus, submitSetupCode, startClaudeSetupToken,
} from './runners/exec.mjs';

/** CLI 턴 실패의 정직 번역 — 시간 초과가 "러너 실행 실패 (exit ?)" 잡음(우리 kill)이나 last.txt
    ENOENT(kill 후 출력 파일만 없는 변종)로 위장되던 것을 종결한다(QA P1-2, 실사용 4회 재현:
    "리릭비디오가 항상 약 300초 후 ENOENT" = 기본 timeoutMs와 정확히 일치. 위장 재현 실측 2026-07-28:
    timeoutMs=3000에서 3.8초 사망 + 배너 잡음 메시지, 시간 초과 언급 0). 판정은 경과 시간 기준 —
    우리 kill 타이머(timeoutMs)가 발화할 만큼 지났으면 표면 오류가 무엇으로 위장했든 원인은 시간 초과다.
    (export: 회귀 테스트용 — 순수 함수) */
/** CLI 러너 대화 턴 기본 상한(chat.mjs가 쓴다). 30분 — 긴 사고 과정 모델이 결과 직전에 죽던 옛 5분(제보 2026-09-07)을
    올린 값. 라우트 maxDuration(chat·room·routines)이 이 값에서 파생되므로 여기 하나만 바꾼다(crewmail 회수는 심박 기준이라 무관). */
export const CLI_CHAT_TURN_TIMEOUT_MS = 30 * 60_000;

export function cliTurnFailure(e, runner, elapsedMs, timeoutMs, { stage = 'exec', kind = 'chat' } = {}) {
  // 정리 확인 불가(cancellationIncomplete)라도 시간 초과면 아래 시간 초과 안내로 번역한다 — 원문 'Runner timed out'이
  // 사용자에게 그대로 나가던 자리(K13). 중단(aborted)은 그대로 돌려준다.
  if (e?.aborted || (e?.cancellationIncomplete && !e?.timedOut)) return e;
  // 시간 초과 판정은 이중 조건 — 경과>=상한 **그리고** (우리 kill 흔적(killed) 또는 read 단계).
  // 경과만 보면 상한 직후 도착한 진짜 벤더 오류(예: 401)까지 '시간 초과'로 치환돼 AUTH_ERR_RE
  // 자가치유가 죽는다(분리 검수 M3 실측: 401@301s가 문구째 소실). killed는 exec 타이머 kill의
  // 확정 신호고, read 단계 ENOENT는 kill 뒤 출력 부재의 위장 본체다.
  if (elapsedMs >= timeoutMs && (e?.killed === true || stage === 'read')) {
    const cap = timeoutMs >= 3_600_000 ? `${Math.round((timeoutMs / 3_600_000) * 10) / 10}시간` : `${Math.round((timeoutMs / 60_000) * 10) / 10}분`;
    const capEn = timeoutMs >= 3_600_000 ? `${Math.round((timeoutMs / 3_600_000) * 10) / 10}h` : `${Math.round((timeoutMs / 60_000) * 10) / 10}min`;
    // 안내는 수신자 인지형(분리 검수 H1·M4) — 이 함수는 CLI 러너 턴에서만 발화하고, CLI 크루에는
    // start_long_task 도구가 없다(chat.mjs commonDirectives hasTools:false와 동일 사실). 잡 턴에
    // "장시간 작업으로 걸어라"는 자기모순이므로 쪼개기 안내로 갈라진다.
    const guide = kind === 'job'
      ? '작업을 더 작은 단위로 쪼개서 다시 걸어 주세요. '
      : '같은 지시를 그대로 다시 보내면 같은 자리에서 다시 멈춥니다 — 작업을 쪼개거나 추론 강도를 낮추거나, 이 러너의 대화 턴에는 장시간 작업 도구가 없으니 SDK 러너(Claude·GLM·Kimi·DeepSeek·OpenRouter·Grok) 에이전트에게 "장시간 작업으로 걸어줘"라고 맡기면 턴 밖에서 끝까지 돌아 결과가 배달됩니다. ';
    const guideEn = kind === 'job'
      ? 'Split the work into smaller pieces and queue it again.'
      : 'Resending the same instruction will stop at the same point — split the work or lower the reasoning effort; this runner\'s chat turns have no long-task tool, so you can also ask an agent on an SDK runner (Claude, GLM, Kimi, DeepSeek, OpenRouter, Grok) to run it as a long task.';
    return Object.assign(new Error(
      `시간 초과: 이 ${kind === 'job' ? '장시간 작업' : '턴'}이 상한 ${cap}을 넘겨 중단됐습니다. ${guide}`
      + `Timed out after the ${capEn} cap — ${guideEn}`,
    ), { timedOut: true, ...(e?.cancellationIncomplete ? { cancellationIncomplete: true, cause: e } : {}) }); // 자동 재개 차단 신호(chat.mjs) 보존
  }
  if (e?.code === 'ENOENT' && stage === 'read') {
    // read 단계 한정 — exec 단계 ENOENT는 "CLI 미설치/PATH"라는 정확한 기존 진단(apiError)이 있다.
    // 여기서 가로채면 환경 오류 최다 케이스의 진단이 사라진다(분리 검수 M2 회귀 지적).
    return new Error('러너가 응답을 남기지 않고 종료했습니다(중단 또는 러너 내부 오류). The runner exited without writing a response.');
  }
  return apiError(e, runner);
}

/** 외부 CLI 러너 1턴 — 워크스페이스를 cwd로, 프롬프트 하나로 실행하고 마지막 응답을 받는다.
    cred = runnerCredEnv 결과({ env, home }) — 회사 자격이 있으면 그 env를 주입(API키/OAuth). 없으면 호스트 로그인.
    caps = 회사 로컬 능력({ fs, browser, shell }) — gemini 도구 게이팅·agy 반경 인자에 반영
    (codex는 2026-08-21부터 샌드박스 없음 — danger-full-access, 유건 지시 "샌드박스 없이"). */
/** codex exec을 `--json`(JSONL 이벤트)으로 돌릴지(순수) — 작업 과정 단계(명령·파일·MCP·추론 요약)를 받으려면 JSON 모드가 필요하다.
    핀 관리본(실측한 버전)일 때만 켠다. PATH 설치본·옛 공용 관리본(버전 모름)은 사람 모드 그대로. ARGO_CODEX_JSON=0이면 끈다(되돌리기 길).
    (export: 회귀 테스트용) */
export const codexJsonMode = (cmd, env = process.env) => !!cmd?.pinned && env.ARGO_CODEX_JSON !== '0';

export async function externalExec({ runner, model, cwd, prompt, timeoutMs = CLI_CHAT_TURN_TIMEOUT_MS, cred = null, signal = null, caps = null, effort = '', workRoots = [], kind = 'chat', mcpServers = null, readOnly = false, onSteerable = null, onEvent = null, msgrGate = null, codexEngine = null }) {
  // msgrGate — 메신저 문맥 턴의 결재 목적지(codex app-server 판정자에만 쓴다, codex-appserver.mjs makeApprovalJudge)
  // codexEngine — 'appserver'|'exec'면 이번 턴 codex 엔진을 고른다(메신저 문맥 codex는 결재가 걸리는 app-server). 없으면 ARGO_CODEX_ENGINE 기본값
  // onEvent — codex 이벤트(exec JSONL·app-server 알림)를 받는 쪽(chat.mjs 작업 과정). 표시용이라 실패해도 턴과 무관하다.
  await ensureCliPath(); // GUI 기동 PATH 보강 — 아래 env 스냅샷(scrubServerSecrets)보다 먼저
  // readOnly — 순수 텍스트 생성 턴(예: 마켓 "이게 뭐예요?" 설명)은 도구가 필요 없다. SDK 경로는 oneshot.mjs의
  // noToolHooks가 도구를 전부 거부한다(allowedTools:[]는 자동 허용 목록일 뿐 도구를 끄지 않는다 — 작업 폴더 안 읽기가
  // 열려 있었다, 2026-09-18 실제 SDK 실측). CLI 러너는 caps로 전권을 받아 왔다(danger-full-access/yolo).
  // 신뢰할 수 없는 제3자 원문을 요약하는 턴이 전권으로 도는 것을 막는다(분리 검수 2026-08-29 HIGH-1):
  // caps를 전부 false로 눌러 gemini(excludeTools)·agy(--sandbox)를 닫고, 아래 codex는 sandbox를
  // read-only로 분기한다. 기본값 false라 크루 채팅·기존 oneshot 경로는 완전 무변경.
  const effCaps = readOnly ? { fs: false, browser: false, shell: false, bypass: false } : caps;
  const t0 = Date.now(); // 실패의 정직 번역용 — cliTurnFailure가 경과 시간으로 시간 초과를 판정한다
  if (runner === 'codex' && (codexEngine ? codexEngine === 'appserver' : process.env.ARGO_CODEX_ENGINE === 'appserver')) {
    // 엔진 하네스 전환 P1(옵트인 플래그) — codex를 app-server(read-only 샌드박스 + 전량 승인)로
    // 돌리고 승인 요청마다 permission-gate 판정을 태운다(셸 1차 방어 — 한계는 codex-appserver.mjs
    // 머리 주석). 기본값은 기존 exec 경로 그대로(회귀 0) — 검증 후 기본 승격.
    // 실패 번역은 exec 경로와 **같은 cliTurnFailure**를 태운다(분리 검수 MEDIUM-4: 안내가 러너
    // 경로별로 갈리지 않게). 한도(limitReached)·중단(aborted)은 이미 정직한 오류라 그대로 통과.
    try {
      return await execCodexAppServer({ model, cwd, prompt, timeoutMs, cred, signal, effort, workRoots, mcpServers, onSteerable, onEvent, msgrGate });
    } catch (e) {
      if (e.limitReached || e.aborted) throw e;
      if (e.appserverUnavailable && codexEngine === 'appserver') throw e; // 이번 턴만 고른 엔진이 시작도 못 했다 — 호출부(chat.mjs)가 폴백한다(원 오류 그대로)
      const t = cliTurnFailure(e, 'codex', Date.now() - t0, timeoutMs, { stage: e.stage ?? 'exec', kind });
      const err = codexOutdatedError(t?.message, await codexPinStale()) ?? t; // 낡은 관리본의 모델 거절 → exec 경로와 같은 업데이트 대기 안내(ko/en)
      if (e.unsetModel) err.unsetModel = e.unsetModel; // 번역하며 새 오류를 만든다 — 모델 '자동' 표시를 옮긴다(아래 exec 경로와 같은 값)
      throw err;
    }
  }
  if (runner === 'codex') {
    const dir = await mkdtemp(join(tmpdir(), 'argo-codex-'));
    const out = join(dir, 'last.txt');
    let auth = null;
    // try는 mkdtemp 직후부터 — 자격 반입 뒤 준비 단계(설정·codexCmd 조달)가 실패해도 finally가 임시 홈(auth.json
    // 사본 포함)을 지운다(K11: 전엔 이 구간이 try 밖이라 조달 실패 시 자격 사본이 임시 폴더에 남았다).
    try {
      // 회사 자격(apikey·oauth 모두 격리 홈의 auth.json — 'clean'+env키 모드는 codex CLI가 env 키를
      // 안 읽어 폐기 2026-07-26)이 있으면 그 홈, 없으면 호스트 로그인 상속
      const baseHome = cred?.home ? cred.home : await codexHome();
      // per-turn CODEX_HOME — baseHome은 회사 간 공유(codexHome)라 config.toml에 caps를 직접 쓰면 경합한다.
      // 이번 턴 전용 홈을 만들고 auth.json만 베이스에서 심링크한 뒤 config.toml에 caps를 써넣는다(격리 + 버전 안정).
      const CODEX_HOME = join(dir, 'home');
      await mkdir(CODEX_HOME, { recursive: true, mode: 0o700 });
      // 자격 반입(심링크 → 복사 폴백) + 턴 뒤 갱신 토큰 회수. 계약은 importCodexAuth/recoverCodexAuth의
      // 주석과 test/codex-auth-import.test.mjs가 잠근다(신규 설치 401의 근본 원인이었던 자리).
      auth = await importCodexAuth(baseHome, CODEX_HOME);
      await writeCodexTurnConfig(CODEX_HOME, mcpServers); // MCP 주입만 — 샌드박스 섹션은 danger-full-access 전환으로 소멸
      const cmd = await codexCmd(); // 관리본(핀) 우선 > 즉석 조달 > PATH 폴백(2026-08-25 반전) — 사용자 설치 없이도 돈다
      // 모델을 비운 턴은 고정 모델로 — `-m` 없이 돌리면 서버 기본 모델이 바이너리 버전마다 바뀐다(codexUnsetModel, 검수 2026-10-08 HIGH).
      // 강도 인자는 크루가 준 모델로 계산한다(비운 모델 = 옛 사상 max→xhigh) — 0.1.97과 같은 인자에 -m만 더한다.
      // ChatGPT 계정은 고정하지 않는다(계정마다 모델이 달라 400 — codexUnsetModel 주석, 2026-10-13).
      const runModel = model || codexUnsetModel(cmd, auth?.mode === 'none' ? null : await codexAuthMode(auth.dst));
      // JSON 모드 — 단계가 stdout JSONL로 흐른다. 경고·실패 문구는 사람 모드와 같은 stderr 줄로 되살려 아래 판정(잠김·apiError·업데이트 안내)이
      // 종전과 같은 글을 보게 한다(codex-json.mjs 머리 주석 — 실측). 명령 출력이 stdout으로 옮겨 오므로 stdout 버퍼는 사람 모드 stderr가 쓰던 만큼 넉넉히.
      const json = codexJsonMode(cmd);
      const reader = json ? createCodexJsonReader({ onEvent }) : null;
      const proc = exec(cmd.file, [
        ...cmd.args,
        // danger-full-access — 유건 지시 2026-08-21 "샌드박스 없이". workspace-write + 홈 한정
        // writable_roots가 "사용 권한이 없다" 차단의 뿌리였다(윈도우 쓰기 전멸 클러스터 포함).
        // 프로세스 수준 방어가 사라짐을 알고 유지 — 남는 방어는 프롬프트 금지 지시(2차)뿐이고,
        // 크루 자기 카드 수정으로 우회 가능하던 반쪽 격리였다(분리 검수 MED-3 판정: 경계 아님).
        // readOnly면 read-only 샌드박스(순수 생성 — 파일·셸 불가). 기본은 전권(유건 지시 2026-08-21).
        'exec', '--sandbox', readOnly ? 'read-only' : 'danger-full-access', '--skip-git-repo-check',
        ...codexEffortArgs(effort, model), // Model-specific effort; legacy max still maps to xhigh.
        ...(json ? ['--json'] : []),
        '--output-last-message', out,
        ...(runModel ? ['-m', runModel] : []),
        // 프롬프트는 표준 입력으로('-' = stdin에서 읽음, 핀 0.149.1 `codex exec --help`). 인자로 넘기면 Windows
        // 32,767자·Linux 인자당 128KB를 넘는 턴이 "spawn ENAMETOOLONG"으로 죽었다(사용자 실측 K01).
        '--', '-', // '--'는 유지 — 뒤 인자가 플래그로 해석되지 않게
      ], { cwd, killTree: true, input: prompt, timeout: timeoutMs, maxBuffer: json ? 64e6 : 32e6, ...(signal ? { signal } : {}), env: { ...scrubServerSecrets(process.env, 'codex'), ...(cred?.env ?? {}), CODEX_HOME } });
      if (reader) proc.child?.stdout?.on('data', (d) => reader.push(d)); // execFile의 버퍼링 옆에 듣는 쪽만 하나 더 — 프로세스 관리(시간 초과·중단·트리 종료)는 그대로
      const run = await proc
        .catch(async (e) => {
          humanizeCodexJsonError(e, reader); // JSON 모드면 stderr를 사람 모드 글로(아래 판정이 같은 입력을 본다)
          const t = cliTurnFailure(e, 'codex', Date.now() - t0, timeoutMs, { stage: 'exec', kind });
          if (CODEX_LOCKUP_RE.test(String(e?.stderr ?? ''))) t.toolLockup = true; // 실패 턴에도 잠김 신호가 실리면 L2로
          const err = codexOutdatedError(t?.message, await codexPinStale()) ?? t; // 낡은 관리본의 모델 거절 → 업데이트 대기 안내(ko/en)
          if (!model && runModel) err.unsetModel = runModel; // 모델 '자동' 턴에 Argo가 넣은 고정 모델 — 단종되면 호출부가 대체한다
          throw err;
        });
      // 도구 잠김은 "성공" 턴으로 위장한다 — 턴은 완주하고 모델이 "도구가 차단됐다"는 답만 남긴다
      // (2026-08-25 제보의 형태). stderr의 벤더 경고를 보고 잠김 턴을 실패로 승격해 자가치유(chat.mjs)에 넘긴다.
      reader?.end();
      if (CODEX_LOCKUP_RE.test(reader ? reader.stderr(run?.stderr) : String(run?.stderr ?? ''))) throw codexLockupError();
      // readFile까지 번역 — kill 후 last.txt가 없어 생 ENOENT가 사용자에게 노출되던 위장 경로(QA P1-2)
      return (await readFile(out, 'utf8').catch((e) => { throw cliTurnFailure(e, 'codex', Date.now() - t0, timeoutMs, { stage: 'read', kind }); })).trim();
    } finally {
      await recoverCodexAuth(auth).catch(() => {}); // 복사 모드의 갱신 토큰 회수 — 임시 홈 삭제 전에
      await recordCodexRollout(join(dir, 'home')).catch(() => {}); // 구독 잔여 한도(K91) — rollout도 임시 홈과 함께 지워지므로 그 전에
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  if (runner === 'gemini') {
    // 회사/host 자격이면 격리 HOME — 이번 턴 settings.json(인증 방식 + caps 도구 게이팅)을 매 턴 쓴다.
    // (자격 없는 경로는 명시 연결 원칙상 도달 안 하지만, 도달 시 호스트 HOME으로 폴백 — 도구 게이팅 없음)
    // 셸을 끈 턴(메신저 지시·readOnly)은 이번 턴 전용 홈에 settings를 쓴다 — 회사 홈 settings.json은 같은 회사의 동시 턴이 덮어써
    // 셸 제외가 풀릴 수 있다(분리 검수 M1). 셸이 켜진 턴은 종전처럼 회사 홈.
    const own = cred?.home && cred?.authType && effCaps?.shell === false ? await geminiPrivateTurnHome(cred.home) : null;
    const turnHome = own?.home ?? cred?.home;
    try {
    if (cred?.home && cred?.authType) await writeGeminiTurnSettings(turnHome, cred.authType, effCaps, workRoots, mcpServers);
    const cmd = await geminiCmd(); // PATH 설치본 > 관리본 > 즉석 조달 — 사용자 설치 없이도 돈다
    // 파일 반경 — gemini-cli는 workspaceContext(cwd + include-directories) **밖의 읽기·쓰기를 벤더
    // 도구가 거부**한다. 반경을 안 넘기면 크루 책상이 회사 폴더 하나로 쪼그라들어, 같은 지시가 codex
    // 크루는 되고 gemini 크루는 "허용된 작업 디렉토리 외부"로 거절된다(라이브 재현 2026-07-30).
    // 전달 채널은 settings.json(writeGeminiTurnSettings의 context.includeDirectories) **하나만** 쓴다
    // — `--include-directories` 플래그는 안 쓴다: ① 벤더가 콤마로 분해해 콤마 폴더가 깨진다(분리
    // 검수 LOW-1) ② 0.21.2에선 두 채널 다 비대화(-p)에서 미적용이라 플래그가 이득도 없다(검수 실증).
    const { stdout } = await exec(cmd.file, [
      ...cmd.args,
      // 프롬프트는 표준 입력으로 — `-p ''`는 비대화 모드만 켜고, 본문은 stdin이 채운다(관리본 0.51.0 --help: "-p …
      // Appended to input on stdin (if any)"). 인자로 넘기면 Windows 32,767자·Linux 인자당 128KB를 넘는 턴이 죽었다(K01).
      '-p', '',
      ...(model ? ['-m', model] : []),
      // yolo — 유건 지시 2026-08-21 "샌드박스 없이, 다른 러너도 동일하게". auto_edit(편집만 자동
      // 승인)에선 셸이 비대화에서 실행 불가라 codex 크루는 되는 지시가 gemini 크루만 막혔다(러너
      // 중립성 위반). 벤더 choices 실측: default|auto_edit|yolo — yolo가 전권과 같은 방향이다.
      '--approval-mode', 'yolo',
    ], { cwd, killTree: true, input: prompt, timeout: timeoutMs, maxBuffer: 32e6, ...(signal ? { signal } : {}), env: { ...scrubServerSecrets(process.env, 'gemini'), ...(cred?.env ?? {}), ...(own ? homeEnv(own.home) : {}) } })
      .catch((e) => { throw cliTurnFailure(e, 'gemini', Date.now() - t0, timeoutMs, { stage: 'exec', kind }); });
    return stdout
      .replace(/^(Loaded cached credentials\.|Data collection is .*|\[STARTUP\].*|\[dotenv.*)\s*$/gim, '')
      .trim();
    } finally { await own?.done(); }
  }
  if (runner === 'antigravity') {
    // BYOA — agy CLI 래핑(권한 근사 적용, codex/gemini와 같은 정직 표기 계열).
    // 자격은 OS 키링이라 env·격리 홈 반입이 없다(host 옵트인 전용, cred는 항상 null 경유).
    // --mode accept-edits — agy가 제공하는 최대 자율 모드다(--help 실측 2026-08-21: choices가
    //   accept-edits, plan 뿐 — codex danger-full-access·gemini yolo 같은 전권 모드가 벤더에 없다).
    //   "샌드박스 없이" 지시(2026-08-21)는 이 러너에선 --sandbox 미전달(전권 기본값에서 이미 그렇다)
    //   까지가 우리가 할 수 있는 전부 — 벤더 한계는 정직 표기 원칙대로 여기 남긴다.
    // --sandbox = 셸 능력 OFF의 근사(agy "terminal restrictions") — SDK 게이트와 달리 사전 카드가
    //   없으므로 근사임을 시스템 프롬프트 안내(commonDirectives)가 보완한다.
    // --print-timeout은 우리 kill(timeoutMs)보다 **30초 짧게** — agy의 이 타이머는 기동(글로그 초기화
    // ~6초+) **이후** 시작돼 총 수명이 타이머+기동이다. 마진이 그보다 작으면 agy가 자기 에러 문구
    // ("timeout waiting for response")를 찍기 전에 우리 kill이 이겨 스트림이 빈 채(killed:true)
    // 제네릭 "exit 1"로 떨어진다 — 5초 마진으로 불충분함을 실스모크로 확정(2026-07-27, ARGO_DEBUG_AGY
    // 관찰: killed:true·stdout/stderr 공백). 기본 5m 방치도 금지 — 우리 상한과 어긋나 이중 대기.
    const cmd = await agyCmd();
    // 마진 30초를 못 지키는 짧은 timeoutMs(<55s)면 --print-timeout을 생략한다 — 그 경우 우리 kill이
    // 지배해 매핑 없는 제네릭 에러가 되지만, 플로어로 마진을 줄여 경합(문구 유실)을 되살리는 것보다
    // 낫다(분리 검수 M3·N5). 현 호출자 최소값은 120s(oneshot)라 실발현 없음. 이 생략 분기에서만은
    // agy 기본 5m가 남는데 kill(timeoutMs)이 항상 먼저라 이중 대기도 없다.
    // 권한 규칙(--settings)은 그 플래그를 아는 agy에만 넘긴다(분리 검수 M2 — 모르는 옛 agy는 플래그 파싱에서 턴 전체가 죽는다).
    const permArgs = (await agySupportsSettings(cmd.file, { cwd })) ? ['--settings', agyPermSettings(effCaps)] : [];
    {
      const agySec = Math.ceil(timeoutMs / 1000) - 30;
      const { stdout, stderr } = await exec(cmd.file, [
        '-p', prompt,
        ...(model ? ['--model', model] : []),
        // gemini와 같은 이유·같은 계산(agyDirArgs=openRoots). agy의 워크스페이스 강제 여부는 **추정**
        // — --add-dir 플래그 존재만 실측(--help), 밖 접근이 실제로 막히는지는 미확인(검수 MEDIUM-3:
        // 본문과 같은 강도로 표기). 막는 버전이면 이 인자가 열고, 안 막는 버전이면 무해.
        ...agyDirArgs(effCaps, workRoots),
        // readOnly(제3자 원문 요약 등)면 plan — 편집 자동 승인을 주지 않는다(K10, agy 1.2.7 --help: choices accept-edits·plan).
        // codex read-only 분기와 같은 방향. 기본은 벤더 최대 자율 모드 accept-edits 그대로.
        '--mode', readOnly ? 'plan' : 'accept-edits',
        ...(effCaps?.shell ? [] : ['--sandbox']), // fail-closed(분리 검수 H2) — caps 미전달(oneshot 등)·readOnly면 제한 켬. codex 상시 샌드박스와 같은 방향
        // 권한 규칙(agy 1.5.18 --settings) — 셸 능력과 같은 방향으로 command 허용/거부. 규칙이 없으면 터미널을 부르는 순간 빈 턴이 된다.
        ...permArgs,
        ...(agySec >= 25 ? ['--print-timeout', `${agySec}s`] : []),
      ], { cwd, killTree: true, timeout: timeoutMs, maxBuffer: 32e6, ...(signal ? { signal } : {}), env: { ...scrubServerSecrets(process.env, 'antigravity'), ...(cred?.env ?? {}) } })
        .catch((e) => { if (process.env.ARGO_DEBUG_AGY) console.error('[debug agy]', JSON.stringify({ code: e.code, killed: e.killed, signal: e.signal, so: String(e.stdout ?? '').slice(-60), se: String(e.stderr ?? '').slice(-120) })); throw cliTurnFailure(e, 'antigravity', Date.now() - t0, timeoutMs, { stage: 'exec', kind }); });
      const text = stdout.replace(/^[IWEF]\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+.*$/gm, '').trim(); // glog 제거 — 시각 필드까지 요구(분리 검수 M2: 'E1234 …'로 시작하는 정상 응답 오삭제 방지)
      if (text) return text;
      // 거절로 빈 턴(규칙 밖 권한 — 작업 폴더 밖 쓰기 등, 또는 --settings를 모르는 옛 agy의 터미널) — 「빈 응답」 대신 막힌 권한을 알린다.
      // 다시 돌리지 않는다(분리 검수 M1): 첫 실행이 이미 허용된 명령·편집을 했을 수 있어, 같은 프롬프트를 다시 돌리면 부작용이 두 번 난다.
      const denied = AGY_PERM_DENIED_RE.exec(String(stderr ?? ''))?.[1];
      if (denied) throw agyPermissionError(denied);
      return text;
    }
  }
  throw new Error(`알 수 없는 외부 러너: ${runner}`);
}

/** agy(Antigravity CLI) 실행 파일 — PATH 설치본 우선, 공식 인스톨러 고정 경로(~/.local/bin/agy) 폴백.
    codex/gemini와 달리 자동 조달은 하지 않는다(인스톨러가 바이너리 다운로드 + 셸 프로파일 수정 —
    사용자 홈을 건드리는 부작용이 있어 명시 설치 안내가 정직하다). */
export async function agyCmd() {
  const onPath = await exec('agy', ['--version']).then(() => true, () => false);
  if (onPath) return { file: 'agy', args: [] };
  const local = join(homedir(), '.local', 'bin', 'agy');
  if (await exists(local)) return { file: local, args: [] };
  // Windows 공식 설치 경로(%LOCALAPPDATA%\agy\bin) — PATH 미등록 GUI 기동 대비. 실기기 미검증(설계 문서).
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const winBin = join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    if (await exists(winBin)) return { file: winBin, args: [] };
  }
  throw new Error('Antigravity CLI(agy)가 설치되어 있지 않습니다. https://antigravity.google/docs/cli/install 에서 설치 후 터미널에서 agy를 실행해 Google 로그인해 주세요. '
    + 'Antigravity CLI (agy) is not installed — install it and sign in with Google, then retry.');
}

/** 이 턴이 **실제로 돈이 청구되는가** — 사용액 표시의 판정 기준(순수 규칙).
    apikey만 청구다. oauth(구독 로그인)·host(이 컴퓨터 CLI 로그인)·자격 없음(호스트 폴백)은 사용자의
    구독 안에서 돌아가므로 청구되지 않는다. SDK는 두 경우 모두 total_cost_usd에 정가 상당액을 리포트하는데,
    그걸 그대로 "이번 달 사용액"으로 보여주면 구독 사용자가 청구서로 오해한다(실사용 신고 2026-07-26:
    "구독료 안에서 쓰는 건지 추가로 청구되는 건지 헷갈린다"). (export: 회귀 테스트용) */
/** 러너 1개의 청구 판정(순수) — type = 회사 자격 타입(없으면 undefined).
    자격이 없을 때의 env 폴백 판정은 **레거시 무표지 행의 소급 판정에만** 실질 영향이 있다
    (신규 턴은 resolveRunner가 저장 자격만 가용으로 보므로 각인 시점엔 항상 자격이 있다 —
    2R 검수 MEDIUM-3). env는 기기 간 동기화되지 않으므로 기기별로 레거시 행 판정이 갈릴 수
    있다 — 알려진 한계로 수용(각인 도입으로 시간이 갈수록 적용 0 수렴). */
const billedByType = (type, runner) => {
  if (type) return type === 'apikey';
  if (runner === 'glm') return !!process.env.GLM_API_KEY;   // sdkEnvFor의 호스트 env 폴백 = 실제 과금(1R HIGH-1)
  if (runner === 'kimi') return !!process.env.KIMI_API_KEY;
  if (runner === 'deepseek') return !!process.env.DEEPSEEK_API_KEY;
  // claude: 두 인증 env 공존 시의 실행 우선순위는 SDK 내부라 추측하지 않는다 — sdkEnvFor가
  // 구독 토큰 존재 시 API 키를 소거해 **실행 자체를 구독으로 확정**한다(2R HIGH-2 결정론화).
  if (runner === 'claude') return !!process.env.ANTHROPIC_API_KEY && !process.env.CLAUDE_CODE_OAUTH_TOKEN;
  return false; // codex·gemini·antigravity 호스트 로그인 = 구독, openrouter 등은 회사 자격 필수
};

export async function isBilledRunner(wsId, runner) {
  return (await billedRunnerMap(wsId))[runner] ?? false;
}

/** { 러너id: 청구 여부 } — 금액 표면 단일 판정(rowBilled)의 두 번째 인자. billing.mjs와
    runnerStatus가 공유한다(중복 구현 금지 — 검수 LOW-9). 자격 파일은 **1회만** 읽는다
    (2R LOW-6: 러너별 병렬 5중 읽기는 손상 시 rename 경합을 만들었다). 손상은 여기서
    결정적으로 1회 throw — 표시 표면의 강등은 billing.mjs(mapOrSuppress)가 담당한다. */
export async function billedRunnerMap(wsId) {
  const s = await loadSecrets(wsId);
  const map = {};
  for (const id of Object.keys(RUNNERS)) map[id] = billedByType(s.runners?.[id]?.type, id);
  // Claude 구독·API 키 분리(2026-12-09) 전의 행은 runner 'claude'로 남았다(그때는 claude 칸 하나에 API 키가 있었다). 구독이 없고 API 키(claude-api)만
  // 있으면 분리 전과 같은 판정이 되게 claude 표지 없는 옛 행도 청구로 본다 — 분리만으로 지난 지출이 금액에서 빠지지 않게. 새 턴 행은 billed 각인이 있어 영향 없다.
  if (!s.runners?.claude?.type && s.runners?.['claude-api']?.value) map.claude = true;
  return map;
}

/** 러너별 회사+호스트 연결 상태 — 설정 UI·크루 카드가 먹는다.
    forPick = 러너 결정(pickRunner)만 쓰는 호출 — 표시용 월 사용량(회전 없는 usage.jsonl 전체 읽기 — 파일 크기에 비례)을 읽지 않고, 호스트 감지(CLI 스폰)는
    이 컴퓨터 로그인(host) 자격이 있을 때만 한다. pickRunner가 보는 값(company.connected·invalid·type) 중 감지에 기대는 것은 host 자격의 invalid뿐이라
    결정 결과는 전체 상태와 같다. 이 모드의 표시 필드(month·hostInstalled 등)는 비어 있다 — 화면에 쓰지 않는다(2026-10-08 메신저 실행권 양보 판정이 집기마다 부른다). */
export async function runnerStatus(wsId, { forPick = false } = {}) {
  let host = forPick ? null : await detectRunners(); // 전체 상태는 종전 순서(감지 먼저)
  const secrets = await loadSecrets(wsId);
  host ??= Object.values(secrets.runners).some((c) => c?.value && credType(c.type) === 'host') ? await detectRunners() : {};
  // host 마커인데 이 컴퓨터 로그인이 없다고 캐시돼 있으면 짧은 주기로 다시 본다 — 터미널에서 다시 로그인하면 10분 캐시를 기다리지 않고
  // "재연결 필요"가 걷히고 러너 선택도 그 러너를 다시 쓴다(2026-10-15 작업 C, #984 LOW-2와 같은 원인). 살아 있는 동안은 종전 캐시 그대로.
  if (Object.entries(secrets.runners).some(([id, c]) => c?.value && credType(c.type) === 'host' && !(host[id]?.installed && host[id]?.authed))) host = await detectRunners(false, { maxAgeMs: HOST_RECHECK_MS });
  // 금액은 단일 판정(rowBilled + billedRunnerMap) — billing.mjs와 같은 함수를 쓴다(중복 금지).
  const usage = forPick ? {} : await monthCostByRunner(wsId, await billedRunnerMap(wsId)).catch(() => ({})); // 표시용 — 실패해도 상태를 막지 않는다
  const out = {};
  for (const [id, meta] of Object.entries(RUNNER_AUTH)) {
    const cred = secrets.runners?.[id];
    out[id] = {
      name: RUNNERS[id]?.name ?? id, // 표시 이름의 단일 진실 — 클라 하드코딩('Claude Agent SDK' 명판 실사고 2026-07-20) 방지
      month: usage[id] ?? null, // 이번 달 사용량(턴·비용) — 러너 카드에 "보이는 상태"
      methods: meta.methods,
      oauthPasteable: !!meta.oauthPasteable,
      connectable: !!meta.connect, // Connect 버튼(CLI 브라우저 로그인 대행) 지원 여부 — codex
      webConnect: !!meta.webConnect, // 웹 브리지(로그인 URL 표시 + 코드 입력) — claude
      hostUsable: hostOptInAllowed(id), // "이 컴퓨터 로그인 사용" 옵트인 — claude는 non-standalone에서만(키체인)
      cli: isCliTurn(id, credType(cred?.type ?? meta.methods?.[0])), // 실행 판정(runnerCredType)과 같은 정규화(검수 L2) // 외부 CLI 래핑. 미연결이면 첫 연결 방식 기준(gemini=apikey → 네이티브 → false)
      crewTools: !!RUNNERS[id]?.crewBridge, // 크루 다리 러너(codex)는 SDK와 같은 크루 도구를 쓴다(K94) — 카드 제한 안내는 cli && !crewTools만
      // claude 원클릭(setup-token)은 데스크톱 번들 사이드카에서만 완주 — 상주/웹은 붙여넣기가 정식 경로
      setupOneClick: id === 'claude' && process.env.ARGO_STANDALONE === '1',
      keyUrl: meta.keyUrl,
      hostInstalled: host[id]?.installed ?? false,
      hostAuthed: host[id]?.authed ?? false, // 호스트 CLI 로그인/env (OAuth 폴백 경로)
      ...(host[id]?.authAt ? { hostAuthAt: host[id].authAt } : {}), // 이 컴퓨터 로그인 파일의 수정 시각(터미널에서 다시 로그인하면 바뀐다) — 키체인 보관(macOS claude)은 알 수 없어 없다
      hostAuthUnknown: host[id]?.authUnknown ?? false, // 키링 자격(antigravity) — 로그인 판정 불가, UI는 단정 금지
      hidden: isHiddenRunner(id), // 숨김 러너(gemini·http) — 명판·목록은 빼고, 판정(pickRunner 명시 지정)은 그대로 쓴다
      retired: isRetiredRunner(id), // 제공 종료(gemini 구독 CLI)만 — 데크 배너·재연결 안내의 열쇠. http는 숨김이되 정상
      company: cred?.value ? {
        connected: true,
        type: credType(cred.type),
        masked: cred.type === 'host' ? '' : maskCred(cred.value),
        ...(typeof cred.savedAt === 'string' ? { savedAt: cred.savedAt } : {}), // 저장·갱신 시각만(자격 내용 아님) — 배너가 다시 로그인 전 만료 기록을 무시하는 기준(#980 LOW-2). 이 필드 도입 전 자격엔 없다
        // 저장 검증 도입 전(철회된 웹 브리지 등)에 들어온 무효 형식 토큰 — 카드가 "재연결 필요"를 보여준다
        ...(cred.type === 'oauth' && oauthFormatError(id, cred.value, 'ko') ? { invalid: true } : {}),
        // host 마커는 이 컴퓨터 CLI 로그인이 살아 있어야 유효 — 로그아웃·미설치면 "재연결 필요".
        // + 이 환경에서 host 옵트인이 허용되지 않으면(예: non-standalone에서 저장된 claude host 마커가
        //   동기화로 데스크톱 standalone에 넘어온 경우 — 재서명 node가 키체인에 막혀 "Not logged in")
        //   invalid로 표시해 pickRunner가 스킵하고 setup-token 재연결을 유도한다(검수 HIGH — 소비 측 대칭 게이트).
        ...(cred.type === 'host' && (!(host[id]?.installed && host[id]?.authed) || !hostOptInAllowed(id)) ? { invalid: true } : {}),
        // host 방식 자체가 이 러너에 더 이상 제공되지 않으면(gemini hostUsable:false — 4R MEDIUM-1) "제공되지 않는 방식"으로 — 환경 제한(hostOptInAllowed: 테넌트·
        // claude standalone)은 여기 넣지 않는다(멀쩡한 claude host 마커를 "제공 종료"로 오표기).
        ...(cred.type === 'host' && !meta.hostUsable ? { invalid: true, unsupportedMethod: true } : {}),
        // 저장 자격의 연결 방식이 더 이상 제공되지 않으면(gemini 구독 oauth — Google이 외부 앱 사용을 막아 2026-09-06부터 API 키 전용) 무효로 표시 —
        // host 마커와 같은 소비 측 대칭 게이트: 배너·명판·자동 선택(pickRunner)·턴 오류가 한목소리로 "재연결 필요"(2R MEDIUM-1: pickRunner만 제외하면
        // 온보딩 게이트·명판은 통과하는데 턴은 "러너 없음"이라 했다). 카드는 API 키 입력을 보인다(runner-connect shownMethod).
        // 뒤집는 집합(전 러너×자격 행렬 3R 실측): gemini oauth(의도) + glm/kimi/openrouter oauth·antigravity apikey(keys PUT 게이트가 막아 새로 저장될 수 없는 레거시만 — 계정→회사 복사가 옮길 수 있어 같은 규칙으로 무효)
        ...(credType(cred.type) !== 'host' && !meta.methods?.includes(credType(cred.type)) ? { invalid: true, unsupportedMethod: true } : {}),
      } : { connected: false },
    };
  }
  return out;
}

/** 지정 러너를 왜 못 썼나 — 러너 대체 턴의 진단 한 줄(2026-10-16 11:43 운영: 카드 codex가 턴 전 판정에서 사용 불가로 claude로 넘어갔는데, 판정 근거가 로그에 없어
    원인(기동 직후 감지 캐시 등)을 확인할 수 없었다). pickRunner가 보는 값(회사 자격 connected·type·invalid·unsupportedMethod)과 그 판정에 쓰인 호스트 감지(installed·authed)
    + 감지 캐시 시각만 — 자격 값·경로·계정은 싣지 않는다. 감지 로직은 바꾸지 않는다(캐시가 있으면 그대로 읽는다). 대체 턴에서만 부른다(chat.mjs). */
export async function runnerPickReason(wsId, id) {
  const before = detectCacheAt(); // 판정이 본 감지 캐시 시각 — 아래 감지가 캐시를 새로 만들면(캐시 없음·만료) 그 사실을 따로 적는다(재검수 LOW: 방금 만든 시각을 판정 근거로 오독)
  const [st, host] = await Promise.all([runnerStatus(wsId, { forPick: true }), detectRunners()]);
  const c = st[id]?.company ?? {};
  const after = detectCacheAt();
  return { connected: !!c.connected, type: c.type ?? null, invalid: !!c.invalid, unsupported: !!c.unsupportedMethod, installed: !!host[id]?.installed, authed: !!host[id]?.authed, detectedAt: after, ...(after !== before ? { freshDetect: true } : {}) };
}
/** 진단 한 줄(순수) — 값은 참거짓·자격 종류 이름·시각뿐. */
export function runnerPickReasonLine(want, ran, r, now = Date.now()) {
  const at = r?.detectedAt ? `${new Date(r.detectedAt).toISOString()}(${Math.max(0, Math.round((now - r.detectedAt) / 1000))}초 전)` : '-';
  return `지정 ${want} 사용 불가 → ${ran} · connected=${!!r?.connected} type=${r?.type ?? '-'} invalid=${!!r?.invalid} unsupported=${!!r?.unsupported} installed=${!!r?.installed} authed=${!!r?.authed} 감지=${at}${r?.freshDetect ? '(진단이 새로 감지 — 판정 때 감지와 다를 수 있음)' : ''}`;
}

/** 턴에 실제로 쓸 러너 결정 — 크루의 러너가 미가용이면 가용한 러너로 폴백(pickRunner).
    어떤 러너든 하나만 연결돼 있으면 모든 크루가 응답하게 하는 관문. forPick — runnerStatus 주석(같은 결정, 사용량·불필요한 감지 생략). */
export async function resolveRunner(wsId, want, { exclude = null, forPick = false } = {}) {
  // ponytail: 회사 기본 러너(K1, 유건 지시 2026-08-08). company.json 읽기 실패는 무해(기존 순서 폴백).
  // 회사 기본 모델(defaultModel)도 같은 파일에서 함께 싣는다 — 턴의 모델 판정(catalog-remote resolveTurnModel)이 회사 파일을 다시 읽지 않게.
  //   판정(runner·fellBack·available)은 바꾸지 않고 필드만 더한다(소비자: chat·oneshot은 모델 판정에, 나머지는 runner·available만 본다).
  let defaultRunner = null; let defaultModel = '';
  try {
    const { loadCompany } = await import('./workspace.mjs');
    const co = await loadCompany(wsId);
    defaultRunner = co?.defaultRunner ?? null;
    defaultModel = typeof co?.defaultModel === 'string' ? co.defaultModel : '';
  } catch { /* 미설정 = null — 기존 RUNNER_AUTH 순서 */ }
  const st = await runnerStatus(wsId, { forPick });
  const picked = pickRunner(st, want, exclude, { defaultRunner });
  // 분리 전 defaultRunner:'claude' + API 키만 연결(구독 미연결) 회사의 호환 경로 — pickRunner가 claude-api로 고를 때
  // resolveTurnModel이 회사 기본 모델(defaultModel)을 그대로 적용하게 실효 defaultRunner를 claude-api로 맞춘다(독립 검수 MED-2).
  const effDefaultRunner = defaultRunner === 'claude' && !st.claude?.company?.connected && picked.runner === 'claude-api' && !picked.fellBack && (!want || want === 'claude')
    ? 'claude-api' : defaultRunner;
  return { ...picked, defaultRunner: effDefaultRunner, defaultModel };
}
