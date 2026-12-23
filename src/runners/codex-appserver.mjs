// codex app-server 엔진 — 엔진 하네스 전환 P1 (스파이크 실증 2026-08-28, 정본 설계는 루트
// ENGINE-HARNESS-DESIGN.md — 커밋 금지 문서라 여기엔 계약 요지만 남긴다).
//
// 방어 목표(정직 표기 — canUseTool "동형"이 아니다. 분리 검수 HIGH-2 라이브 반증 2026-08-28):
// codex를 read-only 샌드박스 + 전량 승인(approvalPolicy: untrusted)으로 돌려, 셸 실행·파일 패치
// 승인 요청마다 permission-gate 판정을 태운다. 이건 **셸 1차 방어**다 — 세션을 여는 첫 명령은
// 게이트를 지나지만, 승인된 대화형 세션에 write_stdin으로 흘러드는 후속 명령은 승인 훅이 없어
// (벤더 ServerRequest 스키마에 write_stdin 승인 없음) 판정 밖이다. 즉 게이트로 셸 읽기 유출을
// **완전 차단하지는 못한다**. 자격 파일(.secrets.json 계열) 유출의 실질 방어는 at-rest 암호화(P1
// 후속)이고, 이 게이트는 현행 danger-full-access(게이트 전무) 대비 순증이다(회귀 아님).
// view_image는 codex 샌드박스 밖 경로라 이 게이트를 지나지 않는다(HIGH-3). MCP 도구 호출은 0.149.1에서 mcpServer/elicitation/request
// (codex_approval_kind: mcp_tool_call)로 승인을 물어 게이트를 지난다(2026-09-22 실측 K94 — 전엔 빈 응답이라 전부 거절됐다).
//
// 계약 근거(전부 2026-08-28 실측 — 재검증은 scripts/runner-contract-probe.mjs):
//  · JSONL 프레이밍(개행 구분 JSON-RPC), initialize→initialized→thread/start→turn/start
//  · 승인 요청: item/commandExecution/requestApproval { command, cwd } — 응답 { decision: 'accept'|'decline' }
//  · 형식 오류 응답은 fail-closed(실행 거부) — 게이트가 죽어도 열리지 않는다
//  · 파일 패치 승인(item/fileChange/requestApproval)은 경로를 직접 싣지 않는다 — 선행 item/started의
//    fileChange 아이템(changes[].path)을 추적해 판정한다. 추적 실패 = 판정 불가 = decline(fail-closed)
//  · 한도 소진은 error 알림의 codexErrorInfo === 'usageLimitExceeded'(+ 재개 시각 문구) — 인증 오류와
//    구분되는 1급 분류(OpenRouter 402/429와 대칭). AUTH_ERR_RE 자가치유를 오발동시키지 않는다.
import { terminateOwnedProcessTree, watchOwnedProcessTree } from './process-tree.mjs';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makePermissionGate } from '../permission-gate.mjs';
import { scrubServerSecrets } from './shared.mjs';
import { codexHome, codexCmd, importCodexAuth, recoverCodexAuth, writeCodexTurnConfig, codexUnsetModel, codexAuthMode } from './codex.mjs';
import { codexModelEffort } from '../model-effort.mjs';

/** 크루 effort → app-server ReasoningEffort 값(순수). CLI 인자(codexEffortArgs)와 같은 사상 —
    기존 모델 max→xhigh, GPT-6 계열은 모델별 값 보존. 미지원 값은 null(모델 기본), GPT-6.1 Sol은 medium. */
export const codexEffortValue = codexModelEffort;

/** 승인 판정자 — permission-gate를 codex 승인 표면에 사상한다(규칙 사본 금지: 판정은 게이트 함수
    자신이 한다). exec는 Bash 판정(명령 문자열 리터럴 방어), 패치는 경로별 Write 판정.
    반환: 'accept' | 'decline'. 판정 불가(경로 미상·게이트 예외)는 decline — fail-closed.
    (export: 회귀 테스트용) */
export function makeApprovalJudge(wsRoot, { workRoots = [], lang = 'ko', msgrGate = null } = {}) {
  // msgrGate = { wsId, slug, from, msgr } — 메신저 문맥 턴이면 SDK 경로와 같은 게이트(D28: 고위험 셸은 결재 카드를 만들고 막는다,
  // 승인된 같은 명령은 한 번 허용). 없으면(데스크톱 턴) 종전 그대로 회사·크루 없이 리터럴 방어만(2026-10-26 총괄 감사 축 A).
  const gate = msgrGate?.wsId && msgrGate.msgr
    ? makePermissionGate(msgrGate.wsId, msgrGate.slug ?? null, wsRoot, msgrGate.from ?? null, lang, workRoots, { msgr: msgrGate.msgr })
    : makePermissionGate(null, null, wsRoot, null, lang, workRoots);
  return async function judge(kind, payload) {
    try {
      if (kind === 'exec') {
        const command = String(payload?.command ?? '');
        if (!command) return 'decline';
        return (await gate('Bash', { command })).behavior === 'allow' ? 'accept' : 'decline';
      }
      if (kind === 'patch') {
        const paths = payload?.paths ?? [];
        if (!Array.isArray(paths) || !paths.length) return 'decline'; // 경로 미상 = 판정 불가
        for (const p of paths) {
          if ((await gate('Write', { file_path: String(p) })).behavior !== 'allow') return 'decline';
        }
        return 'accept';
      }
      if (kind === 'mcp') {
        const server = String(payload?.server ?? ''); const tool = String(payload?.tool ?? '');
        if (!server || !tool) return 'decline'; // 판정 불가
        const params = payload?.params;
        // 인자를 못 읽으면(모양 변경·문자열 등) 경로 검사를 할 수 없다 — 크루 서버 밖은 닫는다(fail-closed, 분리 검수 MED-5). 인자 없는 도구는 {}로 온다.
        if (!params || typeof params !== 'object' || Array.isArray(params)) return server === 'crew' ? 'accept' : 'decline';
        return (await gate(`mcp__${server}__${tool}`, params)).behavior === 'allow' ? 'accept' : 'decline';
      }
      return 'decline'; // 미지의 승인 종류 — 열지 않는다
    } catch {
      return 'decline'; // 게이트 예외도 닫는 방향
    }
  };
}

/** error 알림 → 정직한 실패(순수). 한도 소진은 limitReached 플래그 + 재개 시각을 남겨 상위(chat)가
    인증 오류(자가치유 러너 교체)와 다르게 다루게 한다. (export: 회귀 테스트용) */
// app-server 턴의 개발자 지시(맥 one 실턴 2026-10-26: sandbox가 read-only로 보이면 모델이 "읽기 전용이라 못 한다"며 시도 자체를 포기했다).
// sandbox는 read-only 그대로 둔다(workspace-write면 작업 폴더 안 rm -rf가 승인 판정을 건너뛴다) — 대신 모든 명령·파일 변경이 판정을 거쳐 실행된다고 알린다.
export const APPSERVER_APPROVAL_NOTE = 'Approval mode: this session\'s sandbox is reported as read-only, but that is not a limit on the task. '
  + 'Every command you run and every file change you make is sent to Argo\'s approval check, and runs if it is allowed. '
  + 'Attempt the work the user asked for by actually running the commands or editing the files — do not decline or stop just because the sandbox says read-only. '
  + 'If a step is declined, an approval request goes to the owner: say that it is waiting for approval instead of retrying it another way.';

export function mapTurnError(errParams) {
  const info = errParams?.error?.codexErrorInfo ?? errParams?.codexErrorInfo;
  const message = String(errParams?.error?.message ?? errParams?.message ?? '러너 오류');
  if (info === 'usageLimitExceeded' || /usage limit/i.test(message)) {
    const when = message.match(/try again at ([^.]+)/i)?.[1]?.trim();
    return Object.assign(new Error(
      `Codex 구독 사용 한도에 도달했습니다${when ? ` — ${when}에 재개됩니다` : ''}. 다른 러너를 연결해 두면 그동안 에이전트가 그쪽으로 일합니다. `
      + `Codex usage limit reached${when ? ` — resets at ${when}` : ''}.`,
    ), { limitReached: true, runner: 'codex' });
  }
  // 0.159.3에서 생긴 실패 코드(0.157.1 스키마엔 없다 — 두 바이너리 generate-json-schema 비교, 검수 2026-10-08 LOW). 원문은 진단용으로 뒤에 둔다.
  // 문구에 인증·한도·과부하 단어를 넣지 않는다 — error-class 분류(러너 교체·재시도)는 지금처럼 원문이 정한다.
  if (info === 'tooManyDenials') {
    return new Error('권한 승인 거절이 여러 번 이어져 Codex가 이 턴을 멈췄습니다. 이 작업에 필요한 파일 쓰기·명령 실행이 허용 범위 밖일 수 있습니다. '
      + `Codex stopped this turn after repeated permission denials — the task may need file writes or commands outside the allowed scope. (${message.slice(0, 200)})`);
  }
  if (info === 'flexUnavailable') {
    return new Error('Codex 서버가 지금 이 요청을 처리할 여유가 없습니다. 잠시 뒤 다시 시도해 주세요. '
      + `Codex could not take this request right now — please try again shortly. (${message.slice(0, 200)})`);
  }
  return new Error(message.slice(0, 300));
}

/** app-server 1턴 세션(스트림 지향) — 프로세스와 분리해 가짜 스트림으로 행동 테스트가 가능한 이음매.
    input/output = 서버의 stdin(쓰기)/stdout(읽기) 스트림. judge = makeApprovalJudge 산출.
    반환: { reply }. 실패는 throw(mapTurnError·timedOut). (export: 테스트 이음매) */
export function runAppServerSession({ input, output, prompt, model = '', unsetModel = '', effort = '', cwd, timeoutMs, judge, signal = null, onSteerable = null, onEvent = null, state = null, developerInstructions = '' }) {
  return new Promise((resolveP, rejectP) => {
    let nextId = 1;
    const pending = new Map();
    let done = false;
    let lastAgentText = '';
    let fatal = null; // willRetry:false error 알림 — turn/completed(failed)보다 원문이 정확하다
    const items = new Map(); // itemId → item (fileChange 경로 추적)
    const ended = []; // 턴이 끝나면 풀리는 대기(끼워 넣기 응답을 턴 끝까지만 기다린다)
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); onSteerable?.(null); for (const r of ended.splice(0)) r(false); fn(v); };
    const write = (obj) => { try { input.write(JSON.stringify(obj) + '\n'); } catch { /* 스트림 사망 — 아래 close가 정리 */ } };
    const send = (method, params) => new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      write({ jsonrpc: '2.0', id, method, params });
    });
    const timer = setTimeout(() => {
      write({ jsonrpc: '2.0', id: nextId++, method: 'turn/interrupt', params: {} }); // 베스트에포트 — 실패해도 아래 kill이 정리
      // killed:true — 상위(runners.mjs)가 cliTurnFailure로 kind-aware 문구(잡=쪼개기/대화=SDK 위임)로
      // 덮게 하는 신호(exec 경로의 우리 kill 흔적과 동형). 아래 문구는 그 덮기가 없을 때의 폴백.
      const cap = timeoutMs >= 3_600_000 ? `${Math.round((timeoutMs / 3_600_000) * 10) / 10}시간` : `${Math.round((timeoutMs / 60_000) * 10) / 10}분`;
      finish(rejectP, Object.assign(new Error(`시간 초과: 이 턴이 상한 ${cap}을 넘겨 중단됐습니다. Timed out after the cap.`), { timedOut: true, killed: true }));
    }, timeoutMs); // unref 금지 — 이 타이머가 세션 종결성의 마지막 보루다(스트림이 조용히 죽으면 타이머만 남는다)
    if (signal) signal.addEventListener('abort', () => finish(rejectP, Object.assign(new Error('중단됨'), { aborted: true })), { once: true });

    let buf = '';
    // StringDecoder — 조각(Buffer)마다 toString으로 이으면 한글 한 글자(3바이트)가 조각 경계에 걸릴 때 U+FFFD 세 개로 깨져 답에 "���"가 섞였다
    // (2026-10-13 전수 수색 — #981 시험 가짜 서버와 같은 결함). 문자열 조각(시험의 PassThrough 등)은 그대로 잇는다.
    const dec = new StringDecoder('utf8');
    output.on('data', (d) => {
      buf += typeof d === 'string' ? d : dec.write(d);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; } // 비JSON 잡음(벤더 로그)은 무시
        handle(m).catch(() => { /* 개별 메시지 처리 실패가 세션을 죽이지 않는다 — 승인은 fail-closed */ });
      }
    });
    // 스트림 종료 = 응답 없이 죽음. stage:'read'로 상위(cliTurnFailure)가 "응답 없이 종료" 진단을
    // 붙이게 한다(exec 경로의 read 단계 ENOENT와 동형). fatal(한도 등)이 있으면 그 원문이 우선.
    output.on('close', () => finish(rejectP, fatal ?? Object.assign(new Error('러너가 응답 없이 종료했습니다(app-server 스트림 종료)'), { stage: 'read' })));

    async function handle(m) {
      if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) { // 우리 요청의 응답
        const p = pending.get(m.id);
        if (p) { pending.delete(m.id); m.error ? p.rej(Object.assign(new Error(String(m.error?.message ?? JSON.stringify(m.error))), { rpc: true })) : p.res(m.result); }
        return;
      }
      if (m.id !== undefined && m.method) { // 서버→클라 요청 — 승인이 여기로 온다
        if (/commandExecution\/requestApproval$|^execCommandApproval$/.test(m.method)) {
          const decision = await judge('exec', { command: m.params?.command, cwd: m.params?.cwd });
          write({ jsonrpc: '2.0', id: m.id, result: { decision } });
        } else if (/fileChange\/requestApproval$|^applyPatchApproval$/.test(m.method)) {
          const item = items.get(m.params?.itemId);
          const paths = (item?.changes ?? []).map((c) => c?.path).filter(Boolean);
          const decision = await judge('patch', { paths });
          write({ jsonrpc: '2.0', id: m.id, result: { decision } });
        } else if (m.method === 'mcpServer/elicitation/request' && m.params?._meta?.codex_approval_kind === 'mcp_tool_call') {
          // MCP 도구 호출 승인(0.149.1 실측 K94) — 빈 응답이면 codex가 거절해 크루·브라우저·연결 MCP가 이 경로에서 전부 막혔다.
          // 도구 이름은 메시지에만 있다("…to run tool \"x\"?"). 판정은 SDK 턴과 같은 게이트(mcp__<서버>__<도구>) — 크루 도구는 통과, 그 밖은 인자 경로 검사.
          const tool = String(m.params?.message ?? '').match(/run tool "([^"]+)"/)?.[1] ?? '';
          const decision = await judge('mcp', { server: m.params?.serverName, tool, params: m.params?._meta?.tool_params });
          write({ jsonrpc: '2.0', id: m.id, result: { action: decision === 'accept' ? 'accept' : 'decline', content: {} } });
        } else {
          // 미지의 서버 요청(권한 승격·사용자 입력·MCP elicitation 등) — 열어주지 않는다. 형식이 안 맞는
          // 응답에 codex는 fail-closed(스파이크 실측)라, 빈 응답 = 거부 방향으로 수렴한다.
          console.warn(`[argo] codex app-server 요청 거부(미처리 종류): ${String(m.method).slice(0, 80)}`); // 거부가 조용하면 "도구가 안 된다"의 원인을 못 찾는다
          write({ jsonrpc: '2.0', id: m.id, result: {} });
        }
        return;
      }
      // 알림
      const item = m.params?.item;
      if (item?.id) items.set(item.id, item); // fileChange 경로 추적(승인 시점 참조)
      // 작업 과정(turn-trace) — 항목 시작·끝 알림을 그대로 넘긴다(명령·파일 변경·MCP·추론 요약). 표시용이라 실패는 삼킨다.
      if (onEvent && item && /^item\/(started|completed)$/.test(String(m.method))) { try { onEvent(m); } catch { /* 표시 실패 ≠ 턴 실패 */ } }
      if (m.method === 'item/completed' && item?.type === 'agentMessage' && typeof item.text === 'string') lastAgentText = item.text;
      if (m.method === 'error' && m.params && m.params.willRetry === false) fatal = mapTurnError(m.params);
      if (m.method === 'turn/completed') {
        const status = m.params?.turn?.status;
        if (status === 'completed') finish(resolveP, { reply: lastAgentText.trim() });
        else finish(rejectP, fatal ?? mapTurnError(m.params?.turn ?? {}));
      }
    }

    (async () => {
      await send('initialize', { clientInfo: { name: 'argo', title: 'Argo', version: '0' } });
      write({ jsonrpc: '2.0', method: 'initialized' });
      // 모델을 비운 턴은 unsetModel(exec 경로의 `-m`과 같은 codexUnsetModel) — 강도는 아래처럼 크루가 준 모델로 계산(0.1.97과 같은 값)
      const threadModel = model || unsetModel;
      const th = await send('thread/start', {
        cwd,
        approvalPolicy: 'untrusted', // 전량 승인 — 게이트가 유일한 판정자다. acceptForSession은 쓰지 않는다(세션 우회 방향)
        sandbox: 'read-only',        // 승인 없는 쓰기 경로 자체를 벤더 수준에서 제거
        ...(developerInstructions ? { developerInstructions } : {}), // 판정을 거쳐 실행된다는 안내(APPSERVER_APPROVAL_NOTE) — 읽기 전용 표시를 보고 포기하지 않게
        ...(threadModel ? { model: threadModel } : {}),
      });
      const threadId = th?.thread?.id;
      if (!threadId) throw new Error('thread/start가 스레드 id를 주지 않았습니다');
      const eff = codexEffortValue(effort, model);
      const started = await send('turn/start', { threadId, input: [{ type: 'text', text: prompt }], ...(eff ? { effort: eff } : {}) });
      if (state) state.started = true; // 여기까지 오면 엔진은 쓸 수 있다 — 이 뒤의 실패는 턴 실패(폴백 대상 아님)
      // 끼워 넣기 — 진행 중 턴에 사장 메시지를 더한다(turn/steer, 0.157.1·0.159.3 스키마: expectedTurnId 필수). 거절되거나 응답 전에 턴이 끝나면
      // false — 호출부(chat.mjs)가 받아 두었다가 이 실행 뒤 이어 실행한다. 시간 제한으로 끊지 않는다: 늦게 받아들여진 것을 false로 치면 두 번 전달된다(검수 5).
      const turnId = started?.turn?.id;
      if (turnId && onSteerable && !done) onSteerable(async (text) => {
        if (done) return false;
        const sent = send('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] }).then(() => true, () => false);
        return Promise.race([sent, new Promise((r) => ended.push(r))]);
      });
    })().catch((e) => finish(rejectP, e));
  });
}

// 자식이 끝날 때까지(최대 ms) 기다린다. 이미 끝났거나 없으면 바로.
function waitChildExit(child, ms) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((r) => { const t = setTimeout(r, ms); child.once('exit', () => { clearTimeout(t); r(); }); });
}

/** app-server 엔진 1턴 — externalExec의 codex 분기와 같은 인자 계약(홈 격리·auth 반입/회수·MCP 주입
    전부 동일 경로 재사용), 실행 방식만 exec→app-server. ARGO_CODEX_ENGINE=appserver일 때만 탄다. */
export async function execCodexAppServer({ model, cwd, prompt, timeoutMs = 30 * 60_000, /* runners.mjs CLI_CHAT_TURN_TIMEOUT_MS와 같은 값 — 실사용은 externalExec가 항상 명시 전달(순환 임포트 회피로 리터럴) */ cred = null, signal = null, effort = '', workRoots = [], mcpServers = null, lang = 'ko', onSteerable = null, onEvent = null, msgrGate = null }) {
  const state = { started: false }; // turn/start 전에 실패하면 '엔진을 쓸 수 없음'(appserverUnavailable) — 메신저 문맥의 읽기 전용 폴백 판정(chat.mjs)
  const dir = await mkdtemp(join(tmpdir(), 'argo-codex-as-'));
  let auth = null, child = null, ownership = null;
  let ownershipUnverified = false;
  let stderrTail = '';
  let settled = false;
  let unsetModel = '';
  // try는 mkdtemp 직후부터 — 자격 반입 뒤 준비(설정·codexCmd 조달·스폰)가 실패해도 finally가 임시 홈(auth.json
  // 사본 포함)을 지운다(K76: runners.mjs K11과 같은 모양 — 전엔 이 구간이 try 밖이라 실패 시 자격 사본이 남았다).
  try {
    const baseHome = cred?.home ? cred.home : await codexHome();
    const CODEX_HOME = join(dir, 'home');
    await mkdir(CODEX_HOME, { recursive: true, mode: 0o700 });
    auth = await importCodexAuth(baseHome, CODEX_HOME);
    await writeCodexTurnConfig(CODEX_HOME, mcpServers);
    const cmd = await codexCmd(); // 관리본(핀) 우선 — exec 경로와 같은 조달 규율
    unsetModel = codexUnsetModel(cmd, auth?.mode === 'none' ? null : await codexAuthMode(auth.dst)); // ChatGPT 계정은 비움(계정마다 모델이 달라 400 — codexUnsetModel 주석, 2026-10-13)
    // windowsHide — exec()(shared.mjs)와 동형. 없으면 윈도우 사이드카에서 턴마다 콘솔 창이 뜬다
    // (2026-08-21 제보 계열, 분리 검수 MEDIUM-3). 스폰 실패·비정상 종료는 아래 child 이벤트로 잡는다.
    child = spawn(cmd.file, [...cmd.args, 'app-server'], {
      cwd,
      env: { ...scrubServerSecrets(process.env, 'codex'), ...(cred?.env ?? {}), CODEX_HOME },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    ownership = watchOwnedProcessTree(child);
    child.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-2000); });
    // child 실패를 세션과 경쟁시킨다(분리 검수 HIGH-1·MEDIUM-2). spawn 'error'(ENOENT 등)는 리스너가
    // 없으면 uncaughtException으로 **상주 프로세스를 죽인다**(exec 경로는 promisify라 자동으로 거절이었다).
    // 'exit'의 종료 코드는 exec 경로가 남기던 신호 — isProcessCrash(shared.mjs)가 'exited with code N'을
    // 봐 윈도우 크래시(0xC0000005) 1회 재시도를 발동시킨다. 정상 완료(session resolve)가 먼저면 무시된다.
    const childFail = new Promise((_, rej) => {
      child.on('error', (e) => { if (!settled) rej(Object.assign(e, { stage: 'exec', stderr: stderrTail })); }); // e.code(ENOENT 등) 보존 → apiError가 CLI 미발견 번역
      child.on('exit', (code, sig) => {
        if (settled || code === 0 || code == null) return; // 정상·신호 종료(우리 kill)는 세션 결과가 정한다
        rej(Object.assign(new Error(`app-server exited with code ${code}`), { code, stage: 'exec', stderr: stderrTail }));
      });
    });
    const { reply } = await Promise.race([
      runAppServerSession({
        input: child.stdin, output: child.stdout,
        prompt, model, unsetModel, effort, cwd, timeoutMs, signal, onSteerable, onEvent, state, developerInstructions: APPSERVER_APPROVAL_NOTE,
        judge: makeApprovalJudge(cwd, { workRoots, lang, msgrGate }),
      }),
      childFail,
    ]);
    settled = true;
    return reply;
  } catch (e) {
    if (!model && unsetModel) e.unsetModel = unsetModel; // runners.mjs exec 경로와 같은 표시
    if (e.aborted || e.timedOut) {
      try { await terminateOwnedProcessTree(child, ownership); }
      catch (cleanupError) { e.cause = cleanupError; e.cancellationIncomplete = true; ownershipUnverified = !!cleanupError.ownershipUnverified; }
    }
    settled = true;
    if (!state.started && !e.aborted && !e.timedOut && !e.limitReached) e.appserverUnavailable = true;
    // 스트림 조기 종료 등 원인 불명은 stderr 꼬리를 붙여 정직하게(키류는 상위 apiError 계열이 마스킹)
    if (!e.timedOut && !e.limitReached && e.stage === 'read' && stderrTail && !e.stderr) {
      e.message += `: ${stderrTail.replace(/\s+/g, ' ').slice(-200)}`;
    }
    throw e;
  } finally {
    await ownership?.stop(); // 준비 단계 실패면 child·ownership이 아직 없다
    if (!ownershipUnverified) try { child?.kill(); } catch { /* 이미 종료 */ }
    await recoverCodexAuth(auth).catch(() => {});
    // 임시 홈은 app-server가 끝난 뒤에 지운다 — 종료 중인 codex가 잠금 파일(thread-writer-locks·.coordination.lock)을 다시 만들어
    // 턴마다 argo-codex-as-* 빈 폴더가 남았다(맥 one 실턴 2026-10-26, 12개). 끝나기를 잠깐 기다리고, 그 뒤에도 다시 생기면 한 번 더 지운다.
    if (!ownershipUnverified) await waitChildExit(child, 3000);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (existsSync(dir)) { await new Promise((r) => setTimeout(r, 300)); await rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
}
