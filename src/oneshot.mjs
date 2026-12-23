// 원샷 실행 — 크루 채팅 밖의 단발 AI 호출(크루 카드 생성·직함 추천·기억 정리 등)을 러너 독립으로 돌린다.
// 실사용 신고(2026-07-19): 크루 영입이 Claude SDK 하드코딩이라 Codex만 연결한 사용자는 영입 자체가
// 불가였고, 에러 문구조차 "Claude 키를 연결하라"였다. 어떤 러너든 연결만 되면 이 경로도 돌아야 한다.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { sdkNoDockOptions } from './sdk-no-dock.mjs';
import { noToolHooks } from './permission-gate.mjs';
import { nativeOneShot, nativeRunnerEnabled } from './engine/native-query.mjs'; // 하네스 통일 P-A' — 플래그 러너의 원샷도 Argo 엔진으로(같은 러너 두 경로 갈림 제거)
import { paths } from './workspace.mjs';
import { beginOneShot } from './turn-abort.mjs'; // 앱 셸 자동 업데이트의 작업 중 확인(app/api/app-busy)이 단발 실행도 세게
import { loadCapabilities } from './capabilities.mjs';
import { claudeCliOption } from './runners/tool-update.mjs';
import { goneModelReplacement, learnModel } from './runners/model-discovery.mjs';
import { effectiveModels, normalizeModelId, loadRemoteCatalog, openrouterFallbackModel, resolveTurnModel } from './runners/catalog-remote.mjs'; // 오버레이 반영(분리 검수 MEDIUM-3)
import { runnerStatus, unsupportedMethodStatus, unsupportedMethodNotice, scrubSdkBrand, endpointNotFoundNotice, isEndpointNotFoundMsg, GLM_DEFAULT_MODEL, GROK_DEFAULT_MODEL, KIMI_DEFAULT_MODEL, DEEPSEEK_DEFAULT_MODEL, OPENROUTER_ONBOARD_MODEL, RUNNERS, authExcludedNoRunnerMsg, excludeWith, externalExec, grokCreditNotice, isGrokCreditError, isProcessCrash, isOpenRouterCreditError, isOpenRouterLimitError, isSwallowedSdkError, resolveRunner, runnerCredEnv, sdkEnvFor, visibleRunnerNamesLine, isCliTurn, GEMINI_DEFAULT_MODEL, runnerCredType, CODEX_DEFAULT_MODEL } from './runners.mjs';

/** 단발 프롬프트 1회 실행 — resolveRunner로 가용 러너를 고르고(SDK 또는 벤더 CLI), 실패하면 그 러너를
    누적 제외하고 남은 가용 러너를 차례로 시도한다(스테일 자격 오탐 자가 치유 — chat.mjs의 인증 재시도와
    같은 누적 제외 원칙. 다만 이쪽은 실패 종류를 가리지 않고, chat.mjs는 AUTH_ERR_RE 한정이다).
    model은 SDK·네이티브 러너에 적용(카탈로그 밖 id는 러너 기본으로). CLI 러너는 모델을 넘기지 않는다 — codex는 externalExec가 모델을 비운 턴의 고정 모델(CODEX_UNSET_MODEL)을 넣는다. 반환 { runner, text, usage, costUsd }. */
export async function runOneShot(wsId, prompt, opts = {}) {
  const done = beginOneShot();
  try { return await runOneShotInner(wsId, prompt, opts); } finally { done(); }
}

async function runOneShotInner(wsId, prompt, opts = {}) {
  // timeoutMs는 **두 실행 경로 공통** 상한이다(검수 2026-07-27 M-3): CLI는 externalExec가, SDK는
  // 아래 AbortController가 같은 값을 쓴다. 러너에 따라 상한이 갈리면 같은 작업이 codex로 뽑히면
  // 잘리고 claude로 뽑히면 안 잘린다 — 이 파일의 존재 이유(러너 독립)와 정면 충돌한다.
  // 오래 걸리는 배치(기억 정리)는 호출자가 명시로 늘린다.
  const { lang = 'ko', model = null, maxTurns = 1, timeoutMs = 120_000, readOnly = false, sdk = null, onText = null, only = null, pin = null, signal = null, __query = query, __exclude = null, __crashRetry = false, __gone = null, __failures = [] } = opts;
  // signal — 호출자(크루 턴)의 중단 신호. 사장이 정지하면 원샷도 바로 끊고 {aborted:true}로 던진다 — 시간 초과 문구·크래시 재시도·러너 교체로 바꾸지 않는다
  // (턴 안의 대화 요약이 정지를 무시하고 최대 90초를 더 돌던 자리 — 분리 검수 MEDIUM, chat.mjs threadContextFor).
  const abortedErr = (cause) => Object.assign(new Error('중단됨'), { aborted: true, ...(cause ? { cause } : {}) });
  if (signal?.aborted) throw abortedErr();
  // sdk — Claude SDK 경로에만 적용하는 속도·격리 설정(예: 도구 목록 비우기·짧은 지시문·생각 끄기·계정 원격 MCP 차단). 권한 훅·자격·작업 폴더는 덮지 못하게 허용 목록으로만
  const sdkTune = Object.fromEntries(Object.entries(sdk ?? {}).filter(([k]) => ['tools', 'systemPrompt', 'thinking', 'effort', 'strictMcpConfig', 'mcpServers'].includes(k)));
  // __failures는 재귀에 **명시 전달**(아래 두 recursion) — opts를 직접 오염시키면 호출자가 재사용하는
  // opts 객체에 이전 호출의 실패가 섞인다(분리 검수 L2).
  // 해석 실패(.secrets.json 손상 등)는 미가용으로 — 조용한 호스트 스캐빈징 금지(검수 MEDIUM, chat.mjs와 동일)
  // want=null(무선호) — 이 경로는 러너 독립이 명세라 claude 선호를 가장하지 않는다(선택 순서는 동일)
  // only { runner, types } — 러너와 자격 방식을 고정한다(예: 주인의 Claude 구독만, API 키·다른 러너로 넘어가지 않는다). 아래 자가치유도 건너뛴다
  // pin — 이 러너로만(크루 턴이 이미 고른 러너·자격 그대로, 다른 러너로 넘어가지 않는다 — 대화 요약은 그 크루의 같은 러너로: thread-context.mjs)
  const resolved = pin ? { runner: pin, available: true } : only
    ? { runner: only.runner, available: only.types.includes(await runnerCredType(wsId, only.runner).catch(() => null)) }
    : await resolveRunner(wsId, null, { exclude: __exclude })
      .catch(() => ({ runner: 'claude', available: false, fellBack: false, credButNoCli: [] }));
  if (!resolved.available && only) throw Object.assign(new Error(`no-subscription: ${only.runner} ${only.types.join('/')} not connected`), { code: 'no_subscription' });
  if (!resolved.available) {
    // 자가치유 제외 끝이면 사실대로 — "하나도 연결돼 있지 않습니다"는 거짓(chat.mjs와 동일, Grok 제보 2026-08-06)
    if (__exclude?.length) throw new Error(authExcludedNoRunnerMsg(__exclude, lang));
    // 자격은 연결됐는데 벤더 CLI가 없는 러너(codex/gemini)는 원인을 정확히 — chat.mjs 게이트와 같은 안내.
    // (실사고 2026-07-20: Gemini OAuth만 연결한 Windows 사용자가 "하나도 연결돼 있지 않습니다"를 받아
    //  설정의 '연결됨' 배지와 정면 모순 — 어느 쪽도 거짓말은 아니었지만 사용자에겐 둘 다 거짓이 된다)
    const noCli = (resolved.credButNoCli ?? []).map((id) => RUNNERS[id]?.name || id);
    // 저장 자격의 방식이 더 이상 제공되지 않는 경우(gemini 구독) — chat.mjs 게이트와 같은 안내(3R M-2)
    const unsupported = noCli.length ? [] : unsupportedMethodStatus(await runnerStatus(wsId).catch(() => null));
    if (unsupported.length) throw new Error(unsupportedMethodNotice(lang, unsupported));
    throw new Error(noCli.length
      ? (lang === 'en'
          ? `${noCli.join('/')} is connected but its CLI is not installed on this computer — install it, or connect Claude (no install needed) in Settings → AI connections.`
          : `${noCli.join('/')} 자격은 연결됐지만 이 컴퓨터에 해당 CLI가 설치돼 있지 않습니다 — CLI를 설치하거나, 설치가 필요 없는 Claude를 설정 → AI 연결에서 연결해 주세요.`)
      : (lang === 'en'
          ? `No AI runner is connected — connect ${visibleRunnerNamesLine('en')} in Settings → AI connections.`
          : `AI 러너가 하나도 연결돼 있지 않습니다 — 설정 → AI 연결에서 ${visibleRunnerNamesLine()} 중 하나를 연결해 주세요.`));
  }
  const runner = resolved.runner;
  const goneTo = __gone?.runner === runner ? __gone.to : ''; // 방금 단종으로 거절당해 대신 쓰는 모델(아래 catch)
  let sentModel = '';              // 이 실행이 벤더에 보낸 모델 — 단종 판정용
  let argoPicked = false;          // 그 모델이 회사 설정·호출자가 고른 것이 아니라 Argo가 넣은 기본값인가
  let nothingRan = true;           // 도구를 하나도 실행하지 않았는가 — 실행한 뒤에는 다시 돌리지 않는다(chat.mjs와 같은 원칙)
  let hangGuard = null;            // SDK 경로 hang 상한 타이머 — 아래 finally에서 항상 해제
  const ac = new AbortController(); // catch에서도 봐야 한다(중단 원인을 정직한 문구로 바꾸기 위해)
  const onOuterAbort = () => ac.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true }); // 호출자 중단 → 세 실행 경로(CLI·네이티브·SDK) 공통 ac
  try {
    if (isCliTurn(runner, await runnerCredType(wsId, runner))) { // gemini API 키는 네이티브(아래 nativeOneShot)
      const cred = await runnerCredEnv(wsId, runner); // 회사 자격 우선, 없으면 호스트 로그인
      // caps 명시 전달(분리 검수 2026-08-21 MED-2) — 안 넘기면 러너마다 기본값 방향이 갈려
      // (gemini fail-closed 셸 제외 vs codex 전권) 같은 유틸 턴의 권한이 러너 따라 3갈래가 된다.
      // 능력은 동결 상수(전권)라 값은 하나다 — 채팅 턴과 같은 문맥을 준다.
      // readOnly면 caps를 넘겨도 externalExec가 무력화하지만, 계약을 명시적으로 — 순수 생성 턴은
      // 도구가 필요 없다(신뢰 불가 원문 요약이 전권으로 돌지 않게, 검수 HIGH-1). 기본은 전권 유지.
      const caps = readOnly ? { fs: false, browser: false, shell: false, bypass: false } : await loadCapabilities();
      let sawEvent = false; let ranTool = false;
      const onEvent = runner === 'codex' ? (ev) => {
        sawEvent = true;
        const it = ev?.item ?? ev?.params?.item; // exec JSONL · app-server 알림(이름 표기가 다르다)
        if (it && !['agent_message', 'agentMessage', 'userMessage', 'reasoning', 'error'].includes(it.type)) ranTool = true;
      } : null;
      const text = (await externalExec({ runner, model: goneTo || undefined, cwd: paths(wsId).root, prompt, cred, caps, timeoutMs, readOnly, signal: ac.signal, onEvent })
        .catch((e) => { sentModel = goneTo || e?.unsetModel || ''; argoPicked = true; nothingRan = sawEvent && !ranTool; throw e; })).trim();
      if (!text) throw new Error('empty-reply');
      return { runner, text, usage: {}, costUsd: null }; // 외부 CLI — 토큰 사용량 비노출(채팅 경로와 동일)
    }
    // API 키 방식을 허용하지 않는 고정(구독만)이면 키 env를 비운다 — host 자격은 프로세스 env를 그대로 넘겨 키·토큰·Bedrock/Vertex 설정이 있으면 구독이 아닌 경로로 과금될 수 있다(재검수 LOW)
    const baseEnv = await sdkEnvFor(wsId, runner);
    const sdkEnv = only && !only.types.includes('apikey') ? { ...(baseEnv ?? process.env), ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '' } : baseEnv;
    let text = ''; let isErr = false; let apiErrSt = 0; let failed = null; let usage = null; let costUsd = null;
    // 행(hang) 상한 — SDK 경로엔 타임아웃이 없어 소켓 정체 시 이 async iterator가 영영 안 끝난다.
    // 그러면 호출자(스케줄러)의 in-flight 표시가 안 풀려 그 회사 기억 정리가 **무증상 영구 정지**한다
    // (검수 2026-07-27 M-1). 외부 CLI 경로는 이미 timeoutMs로 상한이 있어 두 경로를 맞추는 것이기도 하다.
    // 지연 SLO가 아니라 순수 hang 가드라 넉넉히 잡는다 — 정상 작업을 잘라내면 안 된다.
    hangGuard = setTimeout(() => ac.abort(), timeoutMs);
    // 모델 선택은 두 엔진이 같은 값을 쓴다(한 곳 정의). openrouter는 카탈로그 검증 — 호출자가 넘긴 타 러너용 모델(예: consolidate의 claude-haiku
    // 하드코딩)이 그대로 나가면 OpenRouter에 없는 id라 400으로 전멸한다(2R 검수 H1). 카탈로그 밖 id는 기본 모델로 강등(chat.mjs 경로와 동일 원칙).
    // 원격 오버레이(alias·retire·add) — 여기는 항상 네이티브/SDK 턴이다(CLI 턴은 위 isCliTurn 분기에서 반환. 러너 축 isCliRunner로 거르면
    // gemini API 키·codex 직결 네이티브 턴이 로드를 건너뛴다 — 2차 검수 지적). chat.mjs:993 크루 턴과 같은 관문(1차 검수 M-4: openrouter만
    // 정규화하면 다음 벤더 폐기 때 같은 버그). chat.mjs와 달리 로드를 **기다린다** — 원샷(첫 영입·기억 정리)은 지연보다 정확한 모델이
    // 중요하고, TTL 캐시라 첫 호출(≤8s) 뒤엔 즉시 반환된다. 무료 모델이 발행 사이에 죽으면(2026-09-08 minimax-m3:free 404) 오버레이만으로 산다.
    await loadRemoteCatalog({ timeoutMs: 2000 }).catch(() => null); // /api/runners와 같은 2s(2차 검수 LOW-6) — 오버레이 없음 = 코드 목록이라 손실이 작다
    const want = normalizeModelId(runner, model); // alias(폐기 id→현행)
    const known = (id) => !!id && effectiveModels(runner, undefined, wsId).some((m) => m.id === id);
    // openrouter 폴백은 chat.mjs와 같은 관문(openrouterFallbackModel) — 원샷은 항상 무료(온보딩 기본) 티어로: 상수도 alias를 지나고,
    // alias 목적지가 카탈로그에 없으면(add 누락, 1차 검수 M-1) 첫 유효 무료 모델로.
    const onboardFallback = () => openrouterFallbackModel(OPENROUTER_ONBOARD_MODEL);
    const osModel = runner === 'glm' ? GLM_DEFAULT_MODEL : runner === 'kimi' ? KIMI_DEFAULT_MODEL
      : runner === 'deepseek' ? (known(want) ? want : DEEPSEEK_DEFAULT_MODEL)
      : runner === 'openrouter' ? (known(want) ? want : onboardFallback())
      : runner === 'grok' ? (known(want) ? want : GROK_DEFAULT_MODEL)
      : runner === 'gemini' ? (known(want) ? want : GEMINI_DEFAULT_MODEL)
      : runner === 'codex' ? (known(want) ? want : CODEX_DEFAULT_MODEL)
      : (model || null);
    // 회사 기본 모델(설정 → 기본 러너·모델) — 호출자가 모델을 넘기지 않았고 러너를 고정하지 않은(pin·only 없음) 원샷이 회사 기본 러너로 돌 때만.
    // 판정은 크루 턴과 같은 한 곳(resolveTurnModel): 다른 러너로 돌면 쓰지 않고, 단종 id는 대체 id로, 목록 밖 id는 버려 위 러너 기본(osModel)으로 돈다.
    // 게이트 모델(유료 요금제 전용 등)은 원샷에 쓰지 않는다 — 크루 턴과 달리 원샷에는 게이트 강등 재시도가 없어, 권한 없는 계정이면 영입 카드·루틴 초안이
    // 실패하거나 자가치유로 다른 벤더로 넘어간다(분리 검수 MEDIUM). 그때는 종전처럼 러너 기본.
    if (!model && !pin && !only && resolved.defaultRunner === runner) await learnModel(wsId, runner, resolved.defaultModel);
    const coPick = (!model && !pin && !only)
      ? resolveTurnModel(runner, { defaultRunner: resolved.defaultRunner ?? null, defaultModel: resolved.defaultModel ?? '', ws: wsId }).eff : '';
    const coModel = coPick && !effectiveModels(runner, undefined, wsId).find((m) => m.id === coPick)?.gated ? coPick : '';
    const sendModel = goneTo || coModel || osModel;
    sentModel = sendModel || ''; argoPicked = !coModel && sentModel !== model;
    if (onText) try { onText(null); } catch { /* 호출자 오류가 실행을 끊지 않게 */ } // 흘려받기 새 시작 — 크래시 재시도로 다시 들어오면 호출자가 모은 글자를 비운다
    const cliOpt = await claudeCliOption(runner); // 따로 업데이트한 Claude 실행기(호환 러너는 빈 값) — 크루 턴과 같은 실행 파일
    if (nativeRunnerEnabled(runner)) {
      // 네이티브 엔진(P-A') — 도구 없는 단발 호출. 오류는 `API Error: <status> …`로 던져 아래 catch(자가치유·안내)가 그대로 받는다.
      let r;
      try { r = await nativeOneShot({ env: sdkEnv, model: sendModel, prompt, signal: ac.signal, lang }); }
      catch (e) {
        // SDK 경로는 삼킨 오류 텍스트를 아래에서 openrouter-credit/limit 접두로 승격하지만 네이티브는 바로 throw라 승격 지점을 지나지
        // 않았다(분리 검수 HIGH-2: 429가 말없이 타 벤더 자가치유로 갈아탐 — 2R 검수 M1 위반). 같은 접두로 승격해 같은 catch 갈래를 태운다.
        const t = `${String(e?.message ?? e)} ${String(e?.body ?? '')}`;
        if (runner === 'openrouter' && isOpenRouterCreditError(t)) throw Object.assign(new Error(`openrouter-credit: ${t.slice(0, 140)}`), { cause: e });
        if (runner === 'openrouter' && isOpenRouterLimitError(t)) throw Object.assign(new Error(`openrouter-limit: ${t.slice(0, 140)}`), { cause: e });
        throw e;
      }
      text = r.text; usage = r.usage; costUsd = null;
    } else for await (const msg of __query({ // __query: 테스트가 SDK 대신 끼운다
      prompt,
      options: {
        abortController: ac,
        ...cliOpt,
        cwd: paths(wsId).root,
        allowedTools: [], // 순수 생성 — 도구 불필요. 단 이것은 자동 허용 목록일 뿐 도구를 끄지 않는다
        hooks: noToolHooks(lang), // 작업 폴더 안 읽기는 SDK가 묻지 않고 허용한다 — 외부 원문을 요약하는 자리라 전부 거부(noToolHooks 주석)
        settingSources: [], // 호스트 머신의 CLAUDE.md 등 미주입(테넌트 격리)
        // 제목을 주면 SDK가 새 세션마다 하는 자동 제목 생성(haiku로 첫 글 전체를 한 번 더 보냄)을 건너뛴다 — Argo는 SDK 세션 제목을 쓰지 않는데
        // 그 요청 비용이 사용자 키로 나갔다(요약 원샷이면 긴 대화 전체가 한 번 더 감, 2026-10-06 CI 실측).
        title: 'Argo',
        maxTurns,
        ...(sdkEnv ? { env: sdkEnv } : {}),
        ...sdkNoDockOptions(),
        // openrouter는 카탈로그 검증 — 호출자가 넘긴 타 러너용 모델(예: consolidate의 claude-haiku
        // 하드코딩)이 그대로 나가면 OpenRouter에 없는 id라 400으로 전멸한다(2R 검수 H1: openrouter-only
        // 회사의 기억 정리 100% 실패). 카탈로그 밖 id는 기본 모델로 강등(chat.mjs 경로와 동일 원칙).
        ...(sendModel ? { model: sendModel } : {}),
        ...sdkTune,
        ...(onText ? { includePartialMessages: true } : {}), // 흘려받기 — 받은 글자 조각을 호출자에게 바로 넘긴다
      },
    })) {
      if (onText && msg.type === 'stream_event' && msg.event?.type === 'content_block_delta' && msg.event.delta?.type === 'text_delta') { try { onText(msg.event.delta.text); } catch { /* 호출자 오류가 실행을 끊지 않게 */ } }
      if (msg.type === 'result') {
        usage = msg.usage; costUsd = msg.total_cost_usd;
        if (msg.subtype === 'success') { text = msg.result; isErr = !!msg.is_error; apiErrSt = Number(msg.api_error_status) || 0; } else failed = msg.subtype;
      }
    }
    if (!text?.trim()) throw new Error(failed || 'empty-reply');
    // SDK 삼킴 승격(chat.mjs와 대칭 — #372 분리 검수 MEDIUM 실측: 죽은 grok 자격의 oneshot이
    // 'API Error: 400 …'을 성공 반환 → 크루 카드·직함·기억에 오류 원문이 영구 저장되는 오염).
    // openrouter 402/429 승격(아래)과 같은 원칙, 게이트는 is_error + 엄격판 이중.
    if (isSwallowedSdkError(isErr, apiErrSt, text)) throw new Error(String(text).trim().slice(0, 600));
    // 402를 성공으로 두면 그 문구가 크루 카드·기억 노트에 영구 저장된다(검수 HIGH-1) — 실패로
    // 승격해 자가치유(다른 가용 러너 1회)·정직한 오류 경로를 태운다.
    if (runner === 'openrouter' && isOpenRouterCreditError(text)) {
      throw new Error(`openrouter-credit: ${text.slice(0, 140)}`);
    }
    // 429(요청 한도)도 성공으로 두면 그 문구가 크루 카드·기억 노트에 저장된다 — 402와 대칭 승격.
    if (runner === 'openrouter' && isOpenRouterLimitError(text)) {
      throw new Error(`openrouter-limit: ${text.slice(0, 140)}`);
    }
    return { runner, text: text.trim(), usage, costUsd: runner === 'openrouter' ? null : costUsd };
  } catch (err) {
    if (signal?.aborted) throw abortedErr(err); // 호출자 중단이 먼저 — 아래 시간 초과 문구·크래시 재시도·러너 교체를 타지 않는다
    // 중단 원인 정정 — abort는 루프 안에서 throw하고 SDK 메시지가 "process aborted by user"다.
    // 그대로 두면 아무도 정지를 안 눌렀는데 "사용자가 중단"으로 읽히고, 자가치유 로그·최종 안내
    // 어디에도 "상한에 걸렸다"는 흔적이 없다 — 이 PR이 없애려던 무증상성이 문구로 남는다(검수 M-1).
    const e = ac.signal.aborted
      ? Object.assign(new Error(`sdk-timeout: ${Math.round(timeoutMs / 1000)}초 안에 응답이 끝나지 않아 중단했습니다`), { cause: err })
      : err;
    // 전용 안내(크레딧·한도·크래시) 뒤에 붙일 "다른 러너 원인" — 전용 분기도 앞선 실패를 증발시키면 안 된다(검수 L1)
    const otherCauses = () => {
      const others = __failures.filter((f) => f.runner !== runner);
      if (!others.length) return '';
      const list = others.map((f) => `${RUNNERS[f.runner]?.name ?? f.runner}: ${f.msg}`).join(' ⁄ ');
      return lang === 'en' ? ` (Other runners also failed — ${list})` : ` (다른 러너도 실패 — ${list})`;
    };
    // 러너별 실패 대장 — 자가치유가 다음 러너로 넘어가면 이 원인은 화면에서 사라졌다(마지막 러너의
    // 오류만 노출). 실사고 2026-08-26: Codex·Grok이 연달아 실패했는데 사용자·운영자 모두 마지막
    // (Grok의 xAI 400, 그마저 Claude 상표로 오표기)만 보고 원인을 못 찾았다. 같은 러너의 재시도는
    // 마지막 결과만 남긴다(대장은 러너당 1줄).
    {
      const rec = { runner, msg: scrubSdkBrand(runner, String(e?.message ?? e)).slice(0, 160) };
      const i = __failures.findIndex((f) => f.runner === runner);
      if (i >= 0) __failures[i] = rec; else __failures.push(rec);
    }
    // 429(요청 한도)는 자가치유 대상이 아니다 — 일시적 한도인데 다른 벤더로 넘기면 사용자 고지 없이
    // 실제 과금 키로 갈아타게 된다(2R 검수 M1). 402(지속적 잔액 소진)와 달리 기다리면 풀린다.
    if (/openrouter-limit/.test(String(e.message))) {
      throw Object.assign(new Error((lang === 'en'
        ? 'OpenRouter rate limit reached (free models: 20/min, and 50/day until $10+ in lifetime credits). Wait a moment and try again, or switch to a paid model.'
        : 'OpenRouter 요청 한도에 걸렸습니다(무료 모델은 분당 20회, 누적 구매 $10 미만이면 하루 50회). 잠시 후 다시 시도하거나 유료 모델로 바꿔 주세요.') + otherCauses()), { cause: e });
    }
    // 단종 — 벤더가 그 모델이 없다고 거절했으면 같은 러너의 새 모델로 러너마다 1회(크루 턴과 같은 판정 한 곳, goneModelReplacement). 러너 교체보다 앞 —
    // 모델 하나가 사라졌다고 다른 벤더로 넘어가지 않게. SDK·네이티브 단발은 도구가 전부 막혀 있어 다시 돌려도 두 번 실행되는 것이 없다.
    if (__gone?.runner !== runner && nothingRan) {
      const to = await goneModelReplacement(wsId, runner, sentModel, String(e?.message ?? e), { auto: argoPicked, signal });
      if (signal?.aborted) throw abortedErr(err);
      if (to) {
        console.warn(`[argo] 원샷 ${runner} 모델 ${sentModel}이 계정 목록에 없음 — ${to}로 재시도(${wsId})`);
        return runOneShot(wsId, prompt, { ...opts, __gone: { runner, to }, __failures });
      }
    }
    // 러너 프로세스가 크래시로 죽었으면 **같은 러너로 1회 먼저** 다시 건다. 크래시는 자격·크레딧이
    // 아니라 그 순간 프로세스가 죽은 것이라 대개 다시 걸면 붙는다. 아래 러너 교체보다 앞에 둔다 —
    // 첫 크래시에 바로 벤더를 갈아타면 사용자가 고른 엔진이 조용히 바뀌고 과금처도 달라진다.
    if (!__crashRetry && isProcessCrash(e?.message)) {
      console.warn(`[argo] 원샷 ${runner} 프로세스 비정상 종료 — 같은 러너로 1회 재시도(${wsId})`);
      return runOneShot(wsId, prompt, { ...opts, __crashRetry: true, __failures });
    }
    // 자가 치유 — 죽은 러너를 **누적 제외**하고 남은 가용 러너를 차례로 시도한다. 재귀는 제외 목록이
    // 매번 1개씩 늘어 러너 수(≤7)로 자연 종료된다. (이전: 1회 제한 — 4러너 연결 상태에서 앞의 둘이
    // 고장나자 멀쩡한 나머지 둘은 시도도 못 받고 영입이 통째로 실패했다. 라이브 재현 2026-07-30.
    // "한 벤더가 죽으면 회사가 선다"는 러너 중립성 원칙 위반이다.)
    // want=null — 선호를 두지 않는다(이전 'claude'는 같은 파일 상단 주석과 모순된 표류였다).
    // (__crashRetry는 ...opts로 이월된다 — 크래시 재시도는 이 체인 전체에서 1회다.)
    if (!only && !pin) {
      const tried = excludeWith(__exclude, runner);
      const alt = await resolveRunner(wsId, null, { exclude: tried }).catch(() => null);
      if (alt?.available && !tried.includes(alt.runner)) {
        console.warn(`[argo] 원샷 ${runner} 실패(${String(e.message).slice(0, 80)}) — ${alt.runner}로 재시도(${wsId}, 제외 ${tried.join(',')})`);
        return runOneShot(wsId, prompt, { ...opts, __exclude: tried, __failures });
      }
    }
    // 402(크레딧 소진)는 연결 문제가 아니다 — "연결 상태 확인" 안내는 키 정상·연결됨 표시와 모순돼
    // 사용자를 오도한다(2R 검수 N2, oneshot 상단 주석의 2026-07-20 모순과 동일 계열). 충전처를 준다.
    if (/openrouter-credit/.test(String(e.message))) {
      throw Object.assign(new Error((lang === 'en'
        ? 'OpenRouter credit balance is too low. OpenRouter is prepaid — top up at https://openrouter.ai/settings/credits and try again.'
        : 'OpenRouter 크레딧 잔액이 부족합니다. OpenRouter는 선불제입니다 — https://openrouter.ai/settings/credits 에서 충전 후 다시 시도해 주세요.') + otherCauses()), { cause: e });
    }
    // xAI도 같은 계열 — 잔액·구독 문제지 연결 문제가 아니다. 위 러너 교체를 먼저 태운 뒤(다른
    // 러너가 연결돼 있으면 영입·기억정리가 살아난다) 갈 곳이 없을 때 충전·구독처를 준다.
    if (runner === 'grok' && isGrokCreditError(String(e.message))) {
      throw Object.assign(new Error(grokCreditNotice(lang) + otherCauses()), { cause: e });
    }
    // 크래시는 "연결을 확인하라"가 **거짓 안내**다. 실사용 신고 2026-08-02: 크레딧도 남아 있고 연결도
    // 정상인 사용자가 이 문구를 받고 "러너 연결 정상인데 왜 계속 실패하죠?"라고 되물었다. 우리가 이미
    // 재시도·러너 교체까지 해봤다는 사실과, 이게 연결·잔액 문제가 아니라는 사실을 그대로 말한다.
    if (isProcessCrash(e?.message)) {
      throw Object.assign(new Error((lang === 'en'
        ? `The AI program crashed on this computer (it was terminated by the OS, not by Argo). This is not a connection or credit problem — Argo already retried and tried other connected runners. If it keeps happening, reinstalling the runner CLI usually fixes it; security software blocking the process is the other common cause. (${String(e.message).slice(0, 120)})`
        : `AI 프로그램이 이 컴퓨터에서 비정상 종료됐습니다(Argo가 아니라 운영체제가 프로세스를 강제 종료했습니다). 연결이나 크레딧 문제가 아닙니다 — Argo가 이미 다시 시도했고, 연결된 다른 러너로도 넘겨봤습니다. 계속 반복되면 러너 CLI 재설치로 해결되는 경우가 많고, 보안 프로그램이 프로세스를 막는 것도 흔한 원인입니다. (${String(e.message).slice(0, 120)})`) + otherCauses()), { cause: e });
    }
    // 엔드포인트 404 — chat과 같은 안내를 여기에도(검수 MEDIUM-3: 402·429·크래시는 양쪽에 있는데 404만
    // 한쪽이었다). oneshot은 온보딩·크루 영입·루틴·기억정리 경로라, base URL이 어긋난 셀프호스트가
    // **가장 먼저 만나는 화면**이 여기다. 원문(러너별 대장)은 그대로 두고 안내만 덧붙인다.
    if (isEndpointNotFoundMsg(e?.message)) {
      throw Object.assign(new Error(`${formatOneShotFailure(__failures, runner, e, lang)}\n\n${endpointNotFoundNotice(lang, runner)}`), { endpointNotFound: true, cause: e });
    }
    throw Object.assign(new Error(formatOneShotFailure(__failures, runner, e, lang)), { cause: e });
  } finally {
    if (hangGuard) clearTimeout(hangGuard); // 성공·실패·자가치유 어느 경로로 빠져나가도 타이머를 남기지 않는다
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** 최종 실패 문구 — 시도한 러너 **전부**의 원인을 러너 이름으로 나열한다(마지막 하나만 보여주면
    앞 러너의 원인이 증발한다 — 2026-08-26 실사고의 교훈). (export: 순수 — 회귀 테스트용) */
export function formatOneShotFailure(failures, lastRunner, lastErr, lang = 'ko') {
  const label = (f) => {
    const name = RUNNERS[f.runner]?.name ?? f.runner;
    return f.msg.startsWith(`${name}: `) ? f.msg : `${name}: ${f.msg}`; // scrub이 이미 이름을 달았으면 중복 금지(검수 M2)
  };
  const list = (failures?.length ? failures : [{ runner: lastRunner, msg: scrubSdkBrand(lastRunner, String(lastErr?.message ?? lastErr)).slice(0, 160) }])
    .map(label);
  return lang === 'en'
    ? `AI call failed — every connected runner was tried. Per-runner cause: ${list.join(' ⁄ ')}`
    : `AI 호출이 실패했습니다 — 연결된 러너를 모두 시도했어요. 러너별 원인: ${list.join(' ⁄ ')}`;
}
