// 러너 카탈로그 — RUNNERS·RUNNER_AUTH·모델 상수·순수 판정 유틸(pickRunner 등).
// (runners.mjs 관심사 분리 2026-07-28 — 의존 0: 다른 모듈을 임포트하지 않는다)

/** 러너별 모델 카탈로그 — id '' = 그 러너의 기본 모델. 라벨은 고유명사라 언어 공통.
    ctx = 모델 컨텍스트 창(토큰) — 네이티브 엔진 압축 기준(catalog-remote contextWindowFor → engine/compact.mjs, 실제 기준은 min(ctx, 전사 예산 128,000)).
    공식 문서·벤더 공개 목록에서 직접 확인한 값만 넣고 항목마다 출처 URL·확인 날짜를 단다(2026-10-05 분리 검수 #7). 확인 못 한 모델은 넣지 않는다(기본 128,000).
    규칙: 문서가 '1M'·'500k'·'200K'처럼 반올림 표기면 그 수(1,000,000 등)로 — 실제 값이 더 커도 압축이 조금 일찍 올 뿐 넘치지 않는다.
    OpenRouter는 제공사(엔드포인트)마다 창이 달라 그 모델 엔드포인트 목록의 최솟값(어느 제공사로 가도 넘치지 않게).
    Claude의 [1m] 변형은 Claude Code --model 접미 규약일 뿐 같은 모델 ID라 그 모델의 문서 값과 같다.
    지금 들어 있는 ctx 45개는 모두 128,000 이상이다(최솟값 glm-4.5-air 128,000 — 2026-10-05 확인). 압축 기준이 min(ctx, 128,000)이라 **현재는 어느 모델의
    동작도 바뀌지 않는다** — 이 값은 전사 예산(compact.mjs TRANSCRIPT_BUDGET_TOKENS)을 글자 상한과 함께 올리거나 창이 128,000보다 작은 모델이 들어올 때 쓰인다. */
import { nativeRunnerEnabled } from '../engine/native-flags.mjs';

export const RUNNERS = {
  claude: {
    // 표시명은 'Claude' — Agent SDK 브랜딩 지침(code.claude.com/docs/en/agent-sdk/overview)이 서드파티 제품에
    // "Claude Code"·"Claude Code Agent" 사용을 금지한다(허용: "Claude Agent"·"Claude"). 실행 경로는 그대로 SDK다.
    name: 'Claude', kind: 'sdk',
    models: [
      // Fable 5.1(2026-09-01) — 1M 컨텍스트가 기본이자 최대라 [1m] 변형 없음. **Agent SDK ≥0.3.251 필수**
      // (번들 CLI 2.1.251+ — 그 아래는 "does not support this model" 400으로 턴이 죽는다. 실측: CLI 2.1.141
      // 거부 / SDK 0.3.258 실턴 통과 2026-09-01). package.json의 SDK 하한이 곧 이 항목의 전제다.
      { id: 'claude-fable-5-1', label: 'Fable 5.1', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
      // Fable 5.2(2026-11-16 유건 "전부 넣어") — **Agent SDK ≥0.3.290 필수**(번들 CLI 2.1.290+; 0.3.280은 400 "version 2.1.290 or newer is required" 실측).
      // 실턴 통과 2026-11-16(SDK 0.3.290, modelUsage=claude-fable-5-2). 첫 항목(러너 전환 기본값)은 5.1 그대로 둔다 — 기본값 변경은 따로 결정.
      { id: 'claude-fable-5-2', label: 'Fable 5.2', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-11-16)
      { id: 'claude-fable-5', label: 'Fable 5', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/fable-5/overview (확인 2026-10-05)
      // Opus 5.5(2026-09-23 유건 요청) — **Agent SDK ≥0.3.280 필수**(번들 CLI 2.1.280+; 0.3.258은 400 "2.1.280 or newer is required" 실측).
      // 실턴 통과 2026-09-23(SDK 0.3.280, 두 변형 모두). effort 기본이 medium이라 크루 미지정이면 high(defaultClaudeEffort).
      { id: 'claude-opus-5-5', label: 'Opus 5.5', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
      { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5 (1M)', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
      { id: 'claude-opus-5', label: 'Opus 5', ctx: 1_000_000 }, // 실턴 통과 2026-07-25 (runOneShot 'ok' — 카탈로그 규칙: 실행 경로 검증 후에만 추가) · ctx 출처 https://platform.claude.com/docs/en/models/opus-5/overview (확인 2026-10-05)
      // [1m] = 1M 컨텍스트 변형(Claude Code CLI --model 접미 규약). 실턴 통과 2026-08-06
      // (SDK 경로 wolff 크루 실챗 왕복 — 두 변형 모두 정상 응답, 4.8[1m]은 모델 자기보고까지 확인).
      { id: 'claude-opus-5[1m]', label: 'Opus 5 (1M)', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-5/overview (확인 2026-10-05)
      { id: 'claude-opus-4-8', label: 'Opus 4.8', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-4-8/overview (확인 2026-10-05)
      { id: 'claude-opus-4-8[1m]', label: 'Opus 4.8 (1M)', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-4-8/overview (확인 2026-10-05)
      // Opus 4.7·4.6 — 이전 세대 Opus(활성). id는 claude-api 모델 카탈로그 정본 표기 그대로(날짜 접미 금지).
      { id: 'claude-opus-4-7', label: 'Opus 4.7', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-4-7/overview (확인 2026-10-05)
      { id: 'claude-opus-4-6', label: 'Opus 4.6', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-4-6/overview (확인 2026-10-05)
      { id: 'claude-opus-4-6[1m]', label: 'Opus 4.6 (1M)', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/opus-4-6/overview (확인 2026-10-05)
      // Sonnet 5.5(2026-09-30 유건 요청) — 실턴 통과 2026-09-30(SDK 0.3.280, 5.5·5.5[1m] 모두 응답 model=claude-sonnet-5-5). effort 기본은 끼워 넣지 않는다.
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
      { id: 'claude-sonnet-5-5[1m]', label: 'Sonnet 5.5 (1M)', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
      { id: 'claude-sonnet-5', label: 'Sonnet 5', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/models/sonnet-5/overview (확인 2026-10-05)
      // Haiku 5.5(2026-11-16 유건 "전부 넣어") — 실턴 통과 2026-11-16(SDK 0.3.280·0.3.290 모두, modelUsage=claude-haiku-5-5).
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5', ctx: 1_000_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-11-16)
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', ctx: 200_000 }, // ctx 출처 https://platform.claude.com/docs/en/about-claude/models/overview (확인 2026-10-05)
    ],
  },
  // Claude API(API 키) — 유건 2026-12-09 「클로드는 구독도 연결하고 api도 연결할 수 있게 해줘.」 claude(구독)와 자격을 따로 두고 동시에 연결한다.
  // 실행 경로·모델은 claude와 같다(같은 SDK, 같은 모델 목록 — 아래에서 claude 목록을 그대로 가리킨다). 판정은 isClaudeRunner로 묶는다.
  'claude-api': { name: 'Claude API', kind: 'sdk', models: null },
  codex: {
    // mcp: 이 러너가 **실제로 MCP 서버를 받는가**. kind로 갈음하면 안 된다 — codex는 CLI지만
    // v0.1.41부터 config.toml(sandbox 설정과 같은 파일)로 MCP를 실제로 받는다. gemini는 settings.json으로
    // 받는다(2026-08-21). antigravity는 설정이 호스트 HOME 전용이라 회사별 주입을 하지 않는다. 화면 경고가 kind만 보면 codex 크루에게
    // "어차피 안 돈다"는 거짓을 말하게 된다(분리 검수 2026-08-19 MED-C).
    name: 'Codex', kind: 'cli', mcp: true,
    // 크루 다리(K94) — 턴마다 격리 홈(mkdtemp)에 config.toml을 써서 동시 턴의 릴레이 토큰이 섞이지 않는 CLI만 켠다.
    // gemini CLI는 회사당 홈 하나(gemini-home-<ws>)라 동시 턴이 settings.json을 덮어써 다른 크루 신원으로 도구가 돌 수 있다(분리 검수 HIGH-2) — 지시 블록 유지.
    crewBridge: true,
    models: [
      // GPT-5.6 패밀리(2026-07-09) — Sol(플래그십)·Terra(중간)·Luna(경량). sol id는 로컬 codex 설정으로 실증
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
      // GPT-6.1 Sol(2026-10-08 유건 결정) — 핀 0.159.3 이상에서만 돈다(0.157.1은 ChatGPT 구독에서 400, 2026-10-07 실측). 기본은 5.6 Sol 유지.
      // 원격 카탈로그(scripts/gen-model-catalog.mjs LEGACY)에는 넣지 않는다 — 옛 앱(핀 0.157.1)이 목록에서 고르면 400이다.
      // 강도를 비우면 medium(서버 기본 low — model-effort.mjs EMPTY_EFFORT).
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      // GPT-6.1 Terra(2026-11-16 유건 "전부 넣어") — Codex 권장 모델(developers.openai.com/codex/models, CLI 0.159.0 이상). 핀 0.159.3 + ChatGPT 로그인 실턴 통과 2026-11-16.
      // 6.1 Sol과 같이 원격 카탈로그 LEGACY에는 넣지 않는다 — 옛 앱 핀 0.157.1에서는 돌지 않을 수 있다(미검증).
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
      // GPT-6 Astra(2026-09-22) — 핀 0.157.1 이상에서만 돈다(0.149.1은 400 — 2026-09-28 실사고, test/codex-pin-lockup.test.mjs가 잠금). 기본은 Sol 유지(유건 결정) — models[0]이 러너 전환 기본값이라 맨 앞에 두지 않는다
      { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
      // GPT-6 Sol·Luna — 핀 0.157.1 + ChatGPT 구독 로그인으로 실제 턴·셸 도구·MCP 호출 확인(2026-09-29).
      { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    ],
  },
  gemini: {
    // hidden — 화면·목록·자동 선택에서 제외(유건 결정 2026-09-03: Antigravity가 같은 구글 모델을 더 안정적으로 실행하고,
    // Gemini CLI는 워크스페이스 계정에서 GOOGLE_CLOUD_PROJECT를 요구해 스모크 실패). 실행 경로는 남긴다 — 이미 gemini로
    // 지정된 크루·저장된 자격은 그대로 돈다(isHiddenRunner 소비처: /api/runners 목록·설정 카드 순서·pickRunner 자동·검진·크루 도구 안내).
    // 2026-09-06 복귀(유건 승인): API 키 자격은 Argo 엔진(네이티브, gemini-wire)으로 돈다 — Hermes·OpenClaw의 gemini 프로바이더와 같은 공개 API 경로.
    // 구독(oauth)·host 자격은 runnerStatus가 무효(재연결 필요)로 표시해 배너·명판·자동 선택·턴이 한목소리다(2R MEDIUM-1). 신규 연결 방식은 API 키뿐(RUNNER_AUTH — Google이 구독의 외부 앱 사용을 막았다). CLI 경로 코드는 남는다(isCliTurn).
    hidden: false,
    name: 'Gemini', kind: 'cli', mcp: true, // settings.json mcpServers 주입(0.21.2 mcp list 실프로브 2026-08-21)
    models: [
      // 실측(2026-07-19): OAuth(Code Assist) 경로 실턴 통과 = 2.5 Pro/Flash. 3.x id는 실존하나
      // (gemini-cli 공식 문서 get-started/gemini-3) Google AI Ultra 구독·유료 계정에만 개방 —
      // 무료 로그인 계정은 "Requested entity was not found"로 턴이 죽는다(실사용 신고 재현·원인 확정).
      // 카탈로그 규칙: 실행 경로 실턴 통과 id만 — 문서만 보고 추가 금지. 단, 접근권 게이트 모델은
      // gated:true(모델 메뉴 배지 표시) + 채팅 런타임 강등 가드(chat.mjs GATED_MODEL_ERR_RE —
      // 기본 모델 1회 자동 재시도) 전제로 허용한다. 첫 항목은 무권한 계정도 도는 모델일 것
      // (러너 전환 시 models[0]이 기본 선택되므로 게이트 모델을 앞에 두면 무료 계정이 이유 없이 죽는다).
      // 2026-10-14: 2.5 Pro·Flash는 예전에 쓴 계정에만 열린다(ai.google.dev deprecations "limited to users who have actively used them") —
      // 새 키는 404 "no longer available to new users"(사용자 제보, Windows 0.1.107). 첫 항목·기본값은 무료 등급이 있는 정식 3.8 Flash
      // (pricing 문서 Free Tier "Free of charge", 2026-10-14 확인). 벤더 오류문이 권하는 3.1 Pro Preview는 무료 등급이 없다("Not available").
      // 옛 2.5 id를 고른 카드는 원격 카탈로그 alias(scripts/gen-model-catalog.mjs LEGACY)가 3.8 Flash로 옮기고, 원격이 없으면 목록 밖 모델 → 기본(3.8 Flash) + '모델 대체' 안내.
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', ctx: 1_048_576 }, // ctx 출처 https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash (확인 2026-10-14)
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', gated: true, ctx: 1_048_576 }, // ctx 출처 https://ai.google.dev/gemini-api/docs/models/gemini-3.1-pro-preview (확인 2026-10-05)
      // 3.6 Flash — ai.google.dev 모델 문서(2026-09-01 확인) stable(3.5·3.7 Flash는 2026-12-08 단종 정리로 뺐다 — RETIRED_MODEL_ALIASES). 같은 3.x 계정 게이트라 gated
      // (이 기기 계정은 라이선스 차단이라 실턴 미검증 — 게이트 모델의 런타임 강등 가드가 안전망).
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', gated: true, ctx: 1_048_576 }, // ctx 출처 https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash (확인 2026-10-05)
    ],
  },
  antigravity: {
    name: 'Antigravity', kind: 'cli',
    // BYOA 2호(2026-07-27) — 구글이 개인용 Gemini Code Assist OAuth를 폐기하고 Antigravity로 이전
    // (피드백 38e5281d가 규명). Gemini **구독** 사용자의 유일한 경로라 CLI(agy) 래핑으로 태운다.
    // 자격은 OS 키링(파일 아님) — 호스트 로그인 옵트인 전용, 붙여넣기·API키 없음(GEMINI_API_KEY 무시 실측).
    // 모델 목록 = `agy models` 실측(아래 2026-11-27 주석). 목록을 바꿀 때는 이 명령이 정본이다. 첫 항목이 러너 전환 기본값.
    models: [
      // 2026-11-27 갱신(유건 "Gemini Antigravity를 구독했으니까 … 신규 모델들 전부 포함시고 (Neon, Carbon 등등) 연결 확인까지").
      // id·라벨 = `agy models`(agy 1.5.18, 유건 계정) 실측. 실턴 = Argo와 같은 인자(-p, --model, --mode plan, --sandbox, --print-timeout)로 19종 전부 통과(2026-11-27).
      // 요금제(antigravity.google/docs/models, 2026-11-27 확인): Hydrogen은 무료 포함 전 요금제, Neon·Carbon·Orchestrator·Claude 5.5는 AI Pro 이상 → gated(유료 전용 배지).
      // 첫 항목(러너 전환 기본값)은 무료 요금제도 쓰는 Hydrogen — gemini 카탈로그와 같은 원칙(models[0]이 무권한 계정에서 죽지 않게).
      // 빠진 것: Gemini 3.7·3.6 Flash·3.1 Pro(이제 Enterprise 전용, 유건 계정 목록에 없음), 2026-11-30 종료(Argon·3.8 Flash·GPT-OSS·Claude 4.6) —
      // 옛 id를 고른 카드는 원격 카탈로그 alias(scripts/gen-model-catalog.mjs LEGACY)가 같은 사고 수준의 Hydrogen으로 옮긴다.
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen' },
      { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen Low' },
      { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen High' },
      { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen XHigh' },
      { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon', gated: true },
      { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon Low', gated: true },
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', gated: true },
      { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon XHigh', gated: true },
      { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon', gated: true },
      { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon Low', gated: true },
      { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon High', gated: true },
      { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', gated: true },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', gated: true },
      { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Antigravity)', gated: true },
      { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 Low (Antigravity)', gated: true },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 High (Antigravity)', gated: true },
      { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Antigravity)', gated: true },
      { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 Low (Antigravity)', gated: true },
      { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 High (Antigravity)', gated: true },
    ],
  },
  kimi: {
    name: 'Kimi', kind: 'sdk-compat',
    models: [
      // platform.kimi.ai 모델 문서(2026-07 확인) — K3가 플래그십(1M 컨텍스트). K2.6·K2.7 Code는 2026-12-08 단종 정리로 뺐다(RETIRED_MODEL_ALIASES → K3)
      { id: 'kimi-k3', label: 'Kimi K3', ctx: 1_048_576 }, // ctx 출처 https://platform.kimi.ai/docs/pricing/chat (확인 2026-10-05)
    ],
  },
  deepseek: {
    // 2026-12-08 유건 "딥시크 API 연결 추가". Kimi·GLM과 같은 Anthropic 호환 배관(api.deepseek.com/anthropic) — 본보기는 Aimee
    // runner-providers.ts ANTHROPIC_COMPAT(Claude Code를 같은 주소에 붙여 유건 계정 실사용 확인 2026-11-02 "에이미에서 딥식은 잘 돌아가").
    // 네이티브 엔진 기본 목록(native-flags)에는 넣지 않는다 — Aimee에서 검증된 SDK 경로로 돌고, 네이티브는 실벤더 실증 뒤 승격(벤더·발행 노트 2).
    name: 'DeepSeek', kind: 'sdk-compat',
    models: [
      // api-docs.deepseek.com(2026-12-08 확인): Anthropic 호환 주소가 받는 모델은 두 개. 첫 항목(러너 전환 기본값)은 값싼 Flash —
      // Aimee가 같은 주소에 이 id로 실사용(유건 확인 2026-11-02). deepseek-v4-flash·deepseek-chat·deepseek-reasoner는 벤더가 종료했다(문서 updates).
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', ctx: 1_000_000 }, // ctx 출처 https://api-docs.deepseek.com/quick_start/pricing (확인 2026-12-08)
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', ctx: 1_000_000 }, // ctx 출처 https://api-docs.deepseek.com/quick_start/pricing (확인 2026-12-08)
    ],
  },
  openrouter: {
    name: 'OpenRouter', kind: 'sdk-compat',
    // BYOK 계열 일반화(설계 2026-07-27) — 키 하나로 수백 모델. 카탈로그 규칙: 이 목록에는
    // **실키 tool_use 스모크(scripts/openrouter-smoke.mjs)를 통과한 id만** 넣는다.
    // 아래 8종 = 2026-07-27 스모크 8/8 통과 실측(일반 응답 + tool_use 왕복).
    // 첫 항목이 러너 전환 시 기본 선택 — 저비용·도구 신뢰성 기준(gemini 카탈로그 관례와 동일).
    // 카탈로그 밖 id는 크루 카드에 넣어도 chat이 기본 모델로 강등한다 — 추가는 스모크 통과 후 여기로만.
    models: [
      // ── 무료 모델(:free) 우선 — **첫 항목은 잔액 0 계정에서도 도는 모델이어야 한다**(gemini
      // 카탈로그와 같은 원칙: models[0]이 러너 전환·모델 미지정의 기본값이라, 유료 모델을 앞에
      // 두면 신규 키($0이 기본)의 영입·기억정리가 전부 402로 죽는다 — 검수 CRITICAL 2026-07-27).
      // 스모크 3/3 통과 실측(유료와 같은 tool_use 왕복 게이트). 무료 티어는 요청 한도(20/분,
      // 누적 구매 $10 미만이면 50/일)와 제공사 용량 편차가 있어 free 플래그로 UI에 배지 표시.
      // 무료 재편 이력(발행 전 재스모크가 관문 — 무료 목록은 제공사 사정으로 죽거나 막힌다):
      //  · 2026-09-02: ling-3.0-flash:free 404·laguna-s-2.1:free 429 제거, minimax-m3:free 3/3 → 온보딩 기본
      //  · 2026-09-08(v0.1.65 발행 전): minimax-m3:free·minimax-m2.7:free 둘 다 404 "unavailable for free"(무료 종료) → 제거.
      //    잔액 0 신규 계정의 첫 영입이 이 모델에 걸려 전멸하던 상태. nemotron-3.5-lightning:free 단독 2/2 통과(기본+tool_use) →
      //    **첫 항목·온보딩 기본**. nemotron-3-super:free는 4회 중 2회 실패(Nvidia 업스트림 과부하 — 스모크 통과 이력 있음) → 무료 풀이
      //    1종뿐이면 회복 여력이 없어 2번째로 살려 둔다(유건 판단 항목). gemma-4:free는 제공사 429 2/2, inkling:free는 403(제한) → 미등재.
      //    발행 뒤 무료 모델이 죽으면 원격 오버레이로 먼저 막는다 — **retire + add(대체 모델) + alias(죽은 id→대체) 3종 세트**. retire만 하면 온보딩
      //    상수는 그대로 벤더로 나간다(oneshot은 alias 목적지가 카탈로그에 없으면 첫 무료 모델로 폴백). 코드 카탈로그·상수는 다음 발행에.
      //    scripts/gen-model-catalog.mjs의 LEGACY에도 같은 retire/alias를 적어야 발행이 핫픽스를 덮어쓰지 않는다(분리 검수 H-1).
      { id: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (Free)', free: true, ctx: 1_000_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/nvidia/nemotron-3.5-lightning:free/endpoints (확인 2026-10-05)
      //  · 2026-11-16: nemotron-3-super-120b-a12b:free가 공개 목록(/api/v1/models)에서 사라졌다(유료판만 남음). 원격 오버레이로 먼저 막았고(LEGACY retire+alias →
      //    3.5 Lightning), 2026-12-08 단종 정리에서 코드 목록에서도 뺐다(RETIRED_MODEL_ALIASES — 원격 없는 첫 실행도 같은 목적지). 무료 풀은 1종이다.
      // ── 유료 — 잔액이 있는 사용자가 명시 선택(품질·속도 우위)
      { id: 'anthropic/claude-haiku-4.5', label: 'Claude Haiku 4.5', ctx: 200_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/anthropic/claude-haiku-4.5/endpoints (확인 2026-10-05)
      { id: 'openai/gpt-5.5', label: 'GPT-5.5', ctx: 1_050_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/openai/gpt-5.5/endpoints (확인 2026-10-05)
      // 2026-09-01 스모크 3/3 통과 추가분(grok-4.6·glm-5.3·gemini-3.7-flash). anthropic/claude-fable-5.1은
      // 같은 스모크에서 402(계정 잔액 — 모델 결함 아님)라 규칙대로 미등재: 잔액 충전 후 스모크 통과 시 추가.
      { id: 'google/gemini-3.7-flash', label: 'Gemini 3.7 Flash', ctx: 1_048_576 }, // ctx 출처 https://openrouter.ai/api/v1/models/google/gemini-3.7-flash/endpoints (확인 2026-10-05)
      { id: 'x-ai/grok-4.6', label: 'Grok 4.6', ctx: 500_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/x-ai/grok-4.6/endpoints (확인 2026-10-05)
      { id: 'x-ai/grok-4.5', label: 'Grok 4.5', ctx: 500_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/x-ai/grok-4.5/endpoints (확인 2026-10-05)
      { id: 'minimax/minimax-m3', label: 'MiniMax M3', ctx: 262_144 }, // ctx 출처 https://openrouter.ai/api/v1/models/minimax/minimax-m3/endpoints (확인 2026-10-05)
      { id: 'qwen/qwen3.7-max', label: 'Qwen3.7 Max', ctx: 1_000_000 }, // ctx 출처 https://openrouter.ai/api/v1/models/qwen/qwen3.7-max/endpoints (확인 2026-10-05)
      { id: 'moonshotai/kimi-k3', label: 'Kimi K3 (OpenRouter)', ctx: 250_000 }, // 직접 연결(kimi 러너)이 더 저렴 — 단일 키 사용자용 · ctx 출처 https://openrouter.ai/api/v1/models/moonshotai/kimi-k3/endpoints (확인 2026-10-05)
      { id: 'z-ai/glm-5.3', label: 'GLM-5.3 (OpenRouter)', ctx: 262_144 },       // 동일 — 직접 연결(glm 러너) 우선 권장 · ctx 출처 https://openrouter.ai/api/v1/models/z-ai/glm-5.3/endpoints (확인 2026-10-05)
      { id: 'z-ai/glm-5.2', label: 'GLM-5.2 (OpenRouter)', ctx: 262_144 }, // ctx 출처 https://openrouter.ai/api/v1/models/z-ai/glm-5.2/endpoints (확인 2026-10-05)
    ],
  },
  grok: {
    name: 'Grok', kind: 'sdk-compat',
    // xAI는 Anthropic 호환 `/v1/messages`를 연다 — 무자격 프로브 실측(2026-08-03):
    // 가짜 키 → 400 `Incorrect API key`(본문이 파싱돼 인증 단계까지 갔다) / 없는 경로 → 404(대조군).
    // 그래서 GLM·Kimi와 같은 sdk-compat 배관을 그대로 쓴다(새 SDK·새 의존성 0).
    //
    // **카탈로그 규칙(실턴 스모크 통과분만 등재)을 아직 못 지킨 상태다 — 이 기기에 xAI 자격이 없다.**
    // 두 id의 근거는 각각 다르고, 직접 연결 스모크는 미실시다:
    //   grok-4.5·grok-4.3  **존재 실측 확정**(2026-08-26 차등 프로브 — xAI는 모델을 키보다 먼저
    //             검사한다: fake key + 없는 모델 → 400 "Model not found", fake key + 이 두 id →
    //             400 "Incorrect API key"로 인증 단계까지 감 = 모델은 실재). 실턴(응답 품질·도구 왕복)은 여전히 미검증.
    // 발행 전에 실키 왕복으로 확정할 것.
    models: [
      // grok-4.6 — docs.x.ai(2026-09-01) 권장 모델(500k). 존재 실측 확정(같은 차등 프로브: fake key +
      //   grok-4.6 → "Incorrect API key" / grok-4.7·grok-5 → "Model not found") + OpenRouter x-ai/grok-4.6
      //   tool_use 왕복 통과. 직접 연결 실키 왕복은 이 기기 저장 자격 만료로 미실시 — 4.5와 같은 상태.
      { id: 'grok-4.6', label: 'Grok 4.6', ctx: 500_000 }, // ctx 출처 https://docs.x.ai/docs/models (확인 2026-10-05)
      { id: 'grok-4.5', label: 'Grok 4.5', ctx: 500_000 }, // ctx 출처 https://docs.x.ai/docs/models (확인 2026-10-05)
      { id: 'grok-4.3', label: 'Grok 4.3', ctx: 1_000_000 }, // ctx 출처 https://docs.x.ai/docs/models (확인 2026-10-05)
    ],
  },
  glm: {
    name: 'GLM', kind: 'sdk-compat',
    models: [
      // docs.z.ai(2026-09-01 확인) — 5.3이 최신 표준·5.3-flash가 경량. OpenRouter 경유 z-ai/glm-5.3
      // tool_use 왕복 통과로 동일 모델 실증(직접 연결 자격은 이 기기에 없음).
      { id: 'glm-5.3', label: 'GLM-5.3', ctx: 1_000_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-5.3 (확인 2026-10-05)
      { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', ctx: 1_000_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-5.3-flash (확인 2026-10-05)
      // 5.2(2026-06-13 출시) — 이전 플래그십(1M 컨텍스트)
      { id: 'glm-5.2', label: 'GLM-5.2', ctx: 1_000_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-5.2 (확인 2026-10-05)
      { id: 'glm-5.1', label: 'GLM-5.1', ctx: 200_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-5.1 (확인 2026-10-05)
      { id: 'glm-4.6', label: 'GLM-4.6', ctx: 200_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-4.6 (확인 2026-10-05)
      { id: 'glm-4.5-air', label: 'GLM-4.5 Air', ctx: 128_000 }, // ctx 출처 https://docs.z.ai/guides/llm/glm-4.5 (확인 2026-10-05)
    ],
  },
};
RUNNERS['claude-api'].models = RUNNERS.claude.models; // 같은 배열 — 한쪽만 고쳐 갈라지지 않게
/** Claude SDK 러너인가 — 구독(claude)·API 키(claude-api)가 같은 실행·모델·추론 강도·도구 검색 동작을 쓴다(자격·구독 한도만 다르다). */
export const isClaudeRunner = (id) => id === 'claude' || id === 'claude-api';

/** "이 컴퓨터 로그인 사용" 옵트인 허용 여부 — runnerStatus·저장(PUT) 라우트가 공유(단일 판정).
    codex/gemini(파일 자격)는 환경 무관. claude(키체인)는 SDK가 키체인을 열 수 있는 non-standalone에서만
    — 데스크톱 번들(ARGO_STANDALONE)은 재서명 node가 키체인에 막혀 회귀를 내므로 제외(setup-token이 정식). */
export const hostOptInAllowed = (runner) =>
  !!RUNNER_AUTH[runner]?.hostUsable
  && !process.env.ARGO_TENANT_OWNER // 다중테넌트 호스팅에선 운영자 CLI 로그인을 테넌트가 빌리지 못하게(setupOneClick과 대칭, 검수 LOW)
  && (runner !== 'claude' || process.env.ARGO_STANDALONE !== '1');

/** 외부 CLI 러너 판정 — 디스패치(chat/oneshot)의 단일 진실. 하드코딩 열거('codex'||'gemini')는
    러너 추가 때마다 배선 누락을 만든다(#119 전수 수색의 교훈) — kind가 카탈로그에 있으니 그걸 쓴다. */
export const isCliRunner = (r) => RUNNERS[r]?.kind === 'cli';
/** 이 자격으로 도는 턴이 외부 CLI인가 — gemini는 API 키 자격이면 Argo 엔진(네이티브)이라 CLI가 아니다(구독·host만 CLI). 카드 정보(runners.mjs)·
    스케줄러(hasTools)·chat·oneshot의 분기가 전부 이 하나를 쓴다(러너 종류만 보던 isCliRunner는 자격 축을 몰라 gemini에서 갈렸다). */
export const isCliTurn = (r, credType) => isCliRunner(r) && !(
  (r === 'gemini' && credType === 'apikey' && nativeRunnerEnabled('gemini'))
  || (r === 'codex' && (credType === 'apikey' || credType === 'oauth') && nativeRunnerEnabled('codex')) // P-B: 옵트인 플래그(ARGO_NATIVE_RUNNERS에 codex 명시)일 때만 — host(이 컴퓨터 로그인)는 CLI
);
export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash'; // 연결 확인(runner-health 턴 모양 프로브)·모델 없는 카드·게이트 모델 강등의 목적지 — 무료 키에서도 열리는 모델(위 models 주석)
export const CODEX_DEFAULT_MODEL = 'gpt-5.6-sol';
/** 모델을 비운 codex CLI 턴의 모델 — 프롬프트로 영입한 자동 에이전트·모델 없는 codex 카드·다른 러너에서 넘어온 대체 턴·목록 밖 모델,
    그리고 CLI 원샷(기억 정리·교정 감지·페르소나·직함·루틴 초안·대화 요약). 예전엔 `-m` 없이 돌아 서버 기본 모델을 썼는데, 서버 기본은
    바이너리 버전마다 바뀐다(0.157.1 = gpt-6-astra, 0.159.3 = gpt-6.1-sol·기본 강도 low — 2026-10-07 머리글 실측). 핀 승격이 이 턴들의
    모델·강도를 말없이 바꾸지 않게 0.157.1(0.1.97) 시절 실제로 돌던 모델을 넣는다(강도 인자는 크루 값 그대로 — 비우면 Astra 서버 기본 medium).
    넣는 자리는 codex.mjs codexUnsetModel(핀 이상 관리본일 때만, ChatGPT 계정은 넣지 않음 — 계정마다 모델이 달라 400, 2026-10-13 총괄 승인).
    바꾸려면 유건 결정 뒤 여기만. */
export const CODEX_UNSET_MODEL = 'gpt-6-astra';

/** 폐기 모델 → 대체 모델(러너별) — 목록에서 뺀 id를 이미 고른 에이전트를 **원격 카탈로그 없이도**(오프라인·첫 실행·ARGO_MODEL_CATALOG=off)
    대체 모델로 돌린다. 없으면 목록 밖 모델이라 기본(codex는 CODEX_UNSET_MODEL)으로 강등되고 '모델 대체' 안내가 붙는다.
    항목: to = 대체 모델, effort = 옛 모델의 서버 기본 강도. 강도를 비운 카드는 인자 없이 서버 기본을 쓰는데, 대체 모델의 서버 기본이
    더 낮으면 옮긴 사실만으로 말없이 얕아진다 — 옮긴 카드의 빈 강도만 이 값으로 채운다(catalog-remote retiredModelEffort: 턴·카드 저장).
    조회는 catalog-remote 한 곳(normalizeModelId — 원격 alias가 먼저, 앱 발행 없이 목적지를 바꿀 길). 옛 앱은 이 표를 모르므로
    scripts/gen-model-catalog.mjs LEGACY에도 같은 retire/alias를 둔다(test/model-catalog-legacy.test.mjs가 두 표를 대조한다).
    GPT-5.5: Codex 서버 목록이 2026-10-14T19:00Z 종료를 안내(~/.codex/models_cache.json upgrade.retirement_at, 2026-10-09 확인). 대체는 5.6 Sol —
    서버가 권하는 6.1 Sol은 핀 0.157.1 옛 앱에서 400이라 원격 alias(옛 앱)와 같은 목적지로 맞춘다. 서버 기본 강도는 gpt-5.5 = medium,
    5.6 Sol = low(같은 파일 default_reasoning_level, 2026-10-09 확인). */
export const RETIRED_MODEL_ALIASES = {
  codex: { 'gpt-5.5': { to: 'gpt-5.6-sol', effort: 'medium' } },
  // 2026-12-08 단종 정리(유건 "네이티브에서 단종되었거나 사용 중단한 모델 정리해"). 목적지 = 벤더가 그 id를 자동으로 보내는 모델(Gemini)·같은 계열 현행(Kimi·OpenRouter).
  // Gemini 3.5·3.7 Flash: AI Studio에서 빠지고 API는 3.6·3.8 Flash로 자동 연결(https://aistudio.google.com/docs/deprecations, 확인 2026-12-08).
  gemini: { 'gemini-3.5-flash': { to: 'gemini-3.6-flash' }, 'gemini-3.7-flash': { to: 'gemini-3.8-flash' } },
  // Kimi K2.6·K2.7 Code: 11-01 이후 가입자에게 막혔고 12월 말 종료 예정(https://platform.kimi.ai/docs/models, 확인 2026-12-08). 대체 = K3.
  kimi: { 'kimi-k2.6': { to: 'kimi-k3' }, 'kimi-k2.7-code': { to: 'kimi-k3' } },
  // Nemotron 3 Super 무료판: 공개 목록에서 사라졌다(2026-11-16, 2026-12-08 /api/v1/models 재확인). 무료↔유료 티어를 넘지 않게 무료 3.5 Lightning으로.
  openrouter: { 'nvidia/nemotron-3-super-120b-a12b:free': { to: 'nvidia/nemotron-3.5-lightning:free' } },
};

/** 크루가 effort를 고르지 않았을 때 claude 러너에 보낼 기본값. Opus 5.5는 API 기본이 medium(Opus 5는 high)이라
    같은 크루가 모델만 바꿔도 얕아지지 않게 high를 준다(유건 결정 2026-09-23). 그 밖의 모델은 '' = SDK 기본 그대로(종전 동작). */
export const defaultClaudeEffort = (model) => (/^claude-opus-5-5(\[1m\])?$/.test(String(model ?? '')) ? 'high' : '');

export const GLM_DEFAULT_MODEL = 'glm-5.3';

const OPENROUTER_402_RE = /^API Error:\s*402\b/i; // 느슨판·엄격판 공용 — 한쪽만 고치면 두 임계가 갈라진다(검수 LOW)
// 429 = 요청 한도(무료 티어 20/분·50~1000/일, 공식 문서 2026-07-27). 402와 같은 표면으로
// 도착하므로 같은 임계 구조를 대칭 적용한다 — 미대응이면 429 원문이 일지→기억으로 정제된다.
const OPENROUTER_429_RE = /^API Error:\s*429\b/i;
const firstOrLast = (s, re) => {
  const lines = String(s ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return !!lines.length && (re.test(lines[0]) || re.test(lines[lines.length - 1]));
};
const strictReply = (s, re) => firstOrLast(s, re)
  && String(s ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !re.test(l)).join('').length <= 60;

/** OpenRouter 402(크레딧 소진) 판정 — CLI가 402를 "성공 텍스트"로 삼킨 결과물(실측). 첫 줄 또는
    마지막 비공백 줄이 402 에러로 시작할 때만 — 서두 문장 뒤에 에러가 붙는 변형(2R N4)은 잡되,
    산문 중간 인용("…'API Error: 402'가 나오면…")은 배제. **oneshot(실패 승격) 전용** —
    미탐이면 402 원문이 크루 카드·기억에 저장되므로 느슨한 쪽이 맞다. chat은 아래 strict를 쓴다(3R F1). */
export const isOpenRouterCreditError = (s) => firstOrLast(s, OPENROUTER_402_RE);

/** chat용 엄격 판정 — 답변이 사실상 402 원문일 때만(에러 줄을 뺀 잔여 텍스트 ≤ 60자).
    chat에서 오탐은 사실 아닌 충전 안내 + **그 턴 일지의 무증상 누락**(creditTurn, 3R F1 실측:
    사장이 402 원문을 붙여넣고 물으면 크루가 그 줄로 답을 시작/끝냄)이라, 서두 인용·해설처럼
    실질 답변이 있는 턴은 통과시킨다. 실측 402는 에러 한 줄 그 자체(±짧은 CLI 서두)다.
    비율 기준이 아니라 **잔여량 절대 상한**인 이유(검수 권고): 비율은 402 문구 길이에 종속돼
    OpenRouter가 문구를 바꾸면 경계가 조용히 이동하고, 긴 서두 변형의 미탐(2R N3 재발)도 빨라진다. */
export const isOpenRouterCreditReply = (s) => strictReply(s, OPENROUTER_402_RE);

/** 429(요청 한도) — 402와 대칭. oneshot=느슨판(실패 승격), chat=엄격판(안내+일지 제외). */
export const isOpenRouterLimitError = (s) => firstOrLast(s, OPENROUTER_429_RE);
export const isOpenRouterLimitReply = (s) => strictReply(s, OPENROUTER_429_RE);

/** SDK가 벤더 API 오류를 "성공 답변 텍스트"로 삼킨 결과물 판정 — OpenRouter 402 선례의 일반형.
    실측(2026-08-31, 가짜 grok 자격 + 실배관): xAI 400에서 SDK result가 subtype 'success' +
    is_error true + result 전체가 `API Error: 400 {"code":"invalid-argument",...}`. 이대로 두면
    오류 원문이 크루 답변으로 채택돼 AUTH_ERR_RE 자가치유·번역이 전부 미발동한다(유건 제보의 실체).
    엄격판: **trim한 답변이 오류 원문으로 시작**할 때만 — 호출부는 result.is_error와 이중 게이트로
    쓴다(오류를 인용·해설하는 정상 답변 보호, openrouter 3R F1과 같은 원칙). */
export const isSdkErrorReply = (s) => /^API Error:\s*\d{3}\b/.test(String(s ?? '').trim());

/** SDK 삼킴 **종합** 판정(순수) — result가 "성공"으로 포장된 벤더 오류인가. 두 신호의 합집합:
    ① result.api_error_status ≥ 400 (실측 2026-08-31: 가짜 grok 자격 실배관에서 400이 실린다 —
       SDK 소스도 is_error+subtype success의 result를 오류 텍스트로 해석) — 'API Error:' 문구
       형식을 SDK가 보장하지 않으므로 형식이 다른 삼킴까지 이 신호가 잡는다(#372 검수 NIT).
    ② 문구 엄격판(isSdkErrorReply) — status 필드가 없는 구버전 SDK 폴백.
    is_error가 거짓이면 항상 거짓 — 오류를 인용하는 정상 답변 보호(이중 게이트 유지). */
export const isSwallowedSdkError = (isError, apiErrorStatus, reply) =>
  !!isError && (Number(apiErrorStatus) >= 400 || isSdkErrorReply(reply));

/** SDK CLI가 **엔드포인트 404**를 "선택한 모델 문제"로 번역한 문구 판정 — 실측(2026-09-05, 로컬 스텁으로
    상태코드별 대조): base URL이 404를 주면 본문이 무엇이든 CLI는 `There's an issue with the selected model
    (<id>). It may not exist or you may not have access to it.`를 낸다. 400은 원문(`API Error: 400 …`)이
    그대로 나오므로 이 문구는 **404 전용 신호**다. 그래서 모델을 바꿔도 같은 문구가 반복된다 — 모델이
    아니라 엔드포인트가 원인이라, 사용자가 "모델이 없다"는 안내를 믿고 모델만 바꾸며 시간을 버린다
    (실사용 제보 2026-09-05: OpenRouter 잔액 있음·모델 무관·VPS). 문구는 CLI 소유라 원문은 보존하고
    행동 안내만 덧붙인다(정직 오류 원칙).
    ⚠ 404의 원인을 단정하지 않는다 — 벤더가 모델 슬러그를 내려도 404다(:free 슬러그는 수시로 내려간다).
    그때는 모델 교체가 정답이라, "바꿔도 소용없다"고 단정하면 사용자를 반대로 몬다(검수 MEDIUM-2). */
export const isEndpointNotFoundMsg = (s) => /There['’ʼ`]?s an issue with the selected model/i.test(String(s ?? ''));

/** 위 404의 행동 안내 — 원인 후보를 확인 순서대로. openrouter는 실제 404 사유(데이터 정책·base URL)를 짚는다. */
export const endpointNotFoundNotice = (lang, runner) => {
  const name = RUNNERS[runner]?.name ?? runner;
  if (runner === 'openrouter') {
    return lang === 'en'
      ? `This wording appears whenever the endpoint answers 404 — the model id is sent unchanged, so the cause is often not the model itself. Check, in order: (1) your OpenRouter privacy settings at https://openrouter.ai/settings/privacy — a data policy that excludes every provider makes all models return 404; (2) if you self-host, OPENROUTER_BASE_URL must be https://openrouter.ai/api (adding /v1 doubles the path and returns 404); (3) an outbound proxy or firewall on the server answering instead of OpenRouter; (4) the model may have been retired by its provider — try one other model once to tell these apart.`
      : `이 문구는 **엔드포인트가 404**를 돌려줄 때 나옵니다 — 모델 id는 그대로 전달되므로 원인이 모델이 아닌 경우가 많습니다. 순서대로 확인해 주세요. ① OpenRouter 개인정보 설정(https://openrouter.ai/settings/privacy) — 데이터 정책이 모든 제공사를 제외하면 전 모델이 404가 됩니다. ② 셀프호스트라면 OPENROUTER_BASE_URL이 https://openrouter.ai/api 여야 합니다(끝에 /v1을 붙이면 경로가 겹쳐 404). ③ 서버의 아웃바운드 프록시·방화벽이 OpenRouter 대신 응답하고 있는지. ④ 이 모델이 제공사 사정으로 내려갔을 수 있습니다 — 다른 모델로 한 번만 시험해 보면 ①~③과 구분됩니다.`;
  }
  return lang === 'en'
    ? `This wording appears whenever the ${name} endpoint answers 404 — the model id is sent unchanged, so the cause is often not the model itself. Check the base URL for ${name}, whether an outbound proxy or firewall is answering instead of the provider, and whether this model was retired (try one other model once to tell these apart).`
    : `이 문구는 ${name} **엔드포인트가 404**를 돌려줄 때 나옵니다 — 모델 id는 그대로 전달되므로 원인이 모델이 아닌 경우가 많습니다. ${name}의 base URL 설정, 서버의 아웃바운드 프록시·방화벽이 제공사 대신 응답하고 있는지, 그리고 이 모델이 내려간 것은 아닌지(다른 모델로 한 번 시험) 확인해 주세요.`;
};

/** 러너 인증 실패의 사용자 안내 — "API Error: 400" 원문만으론 사용자가 할 일을 모른다(유건 제보).
    문구 위치는 grokCreditNotice(grok.mjs)와 같은 서버측 이중언어 계약. 원문 대체가 아니라
    **원문 뒤에 붙이는 행동 안내**로도 쓰인다(정직 오류 원칙 — 벤더 상세 보존). */
export const runnerAuthNotice = (lang, runner) => {
  const name = RUNNERS[runner]?.name ?? runner;
  return lang === 'en'
    ? `${name} sign-in looks expired or invalid — reconnect it in Settings → AI connections, then try again. (If this keeps happening, remove and re-add the connection.)`
    : `${name} 로그인이 만료됐거나 유효하지 않은 것으로 보입니다 — 설정 → AI 연결에서 ${name}을(를) 다시 연결한 뒤 시도해 주세요. (반복되면 연결을 지우고 새로 추가해 주세요.)`;
};

// 채팅 기본 — 품질 우선(유료). 잔액 0이면 402가 뜨지만 안내문이 무료 모델 선택을 짚어 준다.
// ⚠ 이 상수를 무료로 바꾸면 **잔액이 충분한 사용자의 모든 크루 채팅**까지 무료 모델로 내려간다
//   (크루 카드는 model을 기록하지 않아 매 턴 이 기본값을 탄다 — 2R 검수 H1 실증). 온보딩 문제는
//   아래 ONBOARD 상수로 분리해 푼다.
export const OPENROUTER_DEFAULT_MODEL = 'anthropic/claude-haiku-4.5';
// 온보딩·자동 실행 기본(runOneShot) — **잔액 0에서도 도는 무료 모델**. 영입·기억정리·루틴 초안은
// 사용자가 모델을 고를 화면이 없는 자동 호출이라, 유료를 기본으로 두면 신규 키($0이 기본)가
// 연결 직후 첫 영입부터 402로 막힌다(검수 CRITICAL 2026-07-27). 카탈로그 선두와 일치.
export const OPENROUTER_ONBOARD_MODEL = 'nvidia/nemotron-3.5-lightning:free';
// 카탈로그 밖 OpenRouter 모델의 강등 목적지는 catalog-remote.mjs openrouterFallbackModel(오버레이 반영) 한 곳 — chat·oneshot 공용.
export const KIMI_DEFAULT_MODEL = 'kimi-k3';
/** 딥시크 기본 모델 — 모델 없는 카드·원샷·연결 확인 프로브의 목적지. RUNNERS.deepseek.models[0]과 같게 둔다(test/deepseek-runner). */
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash';
/** Grok 기본 모델 — 카탈로그 첫 항목과 같아야 한다(러너 전환·모델 미지정의 기본값). */
export const GROK_DEFAULT_MODEL = 'grok-4.6';

// 러너별 지원 인증 방식. apikey=붙여넣기(4러너 공통), oauth=붙여넣기 토큰(claude) 또는 호스트 로그인(codex/gemini).
// glm은 Anthropic 호환 토큰(사실상 apikey)만.
// connect: 벤더 CLI의 브라우저 로그인을 서버가 대신 실행할 수 있는 러너(로컬/데스크톱 전용).
//   bin/loginArgs=로그인 실행, statusArgs=읽기전용 상태확인, ok=로그인됨 판정 정규식.
//   codex만 spawn 가능한 login이 있다. claude는 이 CLI에 login 서브커맨드가 없어(구독은 키체인)
//   oauthPasteable 토큰 붙여넣기로, gemini는 CLI 설치 후 로그인 안내로 대체한다.
/** 숨김 러너 — 새로 고르거나 자동으로 잡히지 않는다(기존 지정·자격은 유효). 목록을 만드는 모든 자리가 이 판정을 쓴다. */
export const isHiddenRunner = (id) => !!RUNNERS[id]?.hidden;
/** 제공 종료 러너 — 숨김 러너 전부. 자격 저장 거절·'더 이상 제공되지 않음' 안내는 이 판정을 쓴다(분리 검수 HIGH-2·MEDIUM-3). */
export const isRetiredRunner = (id) => !!RUNNERS[id]?.hidden; // 숨김 = 제공 종료(카드 전용 숨김이던 http 러너는 걷어냈다 — 2026-09-18)
export const visibleRunnerIds = () => Object.keys(RUNNERS).filter((id) => !isHiddenRunner(id));
/** 안내문용 가시 러너 이름 줄 — ko "Claude·Codex·…", en "Claude, Codex, …, or Grok". 하드코딩 4곳(chat/oneshot/persona/trial)이
    숨김 러너를 권하던 것의 단일 원천. **반드시 템플릿 리터럴 안에서** 보간할 것(작은따옴표 안이면 원문이 사용자에게 노출 — 재검수 HIGH 실사고). */
export const visibleRunnerNamesLine = (lang = 'ko', exclude = []) => {
  const names = visibleRunnerIds().filter((id) => !exclude.includes(id)).map((id) => RUNNERS[id].name);
  if (lang === 'en') return names.length > 1 ? `${names.slice(0, -1).join(', ')}, or ${names.at(-1)}` : (names[0] ?? '');
  return names.join('·');
};
/** 연결된 것이 숨김 러너뿐인가(runnerStatus dict) — "연결은 됐는데 제공 종료" 전용 안내 분기(재검수 MEDIUM-5) */
export const onlyHiddenConnectedStatus = (st) => {
  const on = Object.entries(st ?? {}).filter(([, r]) => r?.company?.connected && !r?.company?.invalid);
  return on.length > 0 && on.every(([id]) => isRetiredRunner(id)); // 제공 종료만 — 카드 전용 숨김(http)은 정상 연결
};

/** 저장 자격의 연결 방식이 더 이상 제공되지 않는 러너(runnerStatus가 unsupportedMethod를 단 것)만 있고 가용 러너가 없는가 — 그 러너 id 목록(빈 배열=해당 없음).
    "하나도 연결돼 있지 않습니다"는 이 회사에 거짓이다(3R M-2 — main의 onlyHiddenConnectedStatus 안내가 hidden 해제로 꺼지면서 총부정 문구로 낙하했다). */
export const unsupportedMethodStatus = (st) => {
  const rows = Object.entries(st ?? {}).filter(([, r]) => r?.company?.connected);
  if (rows.some(([id, r]) => !r.company.invalid && !isHiddenRunner(id))) return [];
  return rows.filter(([, r]) => r.company.unsupportedMethod).map(([id, r]) => ({ id, type: r.company.type }));
};
const METHOD_NAME = { ko: { apikey: 'API 키', oauth: '구독 로그인', host: '이 컴퓨터 로그인' }, en: { apikey: 'API key', oauth: 'subscription login', host: "this computer's login" } };
const ro = (s) => { const c = s.charCodeAt(s.length - 1); const jong = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 : 0; return jong && jong !== 8 ? '으로' : '로'; }; // 받침(ㄹ 제외)이면 '으로'
/** 그 안내문(서버 언어 인자 — visibleRunnerNamesLine과 같은 규칙, 템플릿 보간 전용). 저장된 방식·지금 제공되는 방식은 러너별로 파생한다(하드코딩 "구독→API 키"는
    antigravity 레거시 apikey에서 정반대 안내 — 4R LOW-1). "다른 러너" 목록에서 그 러너는 뺀다(4R LOW-3). */
export const unsupportedMethodNotice = (lang, entries) => {
  const en = lang === 'en'; const M = METHOD_NAME[en ? 'en' : 'ko'];
  const offeredOf = (id) => { const a = RUNNER_AUTH[id] ?? { methods: [] }; return [...a.methods, ...(a.hostUsable ? ['host'] : [])].map((m) => M[m] ?? m); };
  const parts = entries.map(({ id, type }) => ({ name: RUNNERS[id]?.name || id, stored: M[type] ?? String(type), offered: offeredOf(id) }));
  const others = visibleRunnerNamesLine(en ? 'en' : 'ko', entries.map((e) => e.id));
  if (en) {
    return parts.map((p) => `The stored ${p.name} connection method (${p.stored}) is no longer offered${p.offered.length ? ` — reconnect ${p.name} with ${p.offered.join(' or ')}` : ''}.`).join(' ')
      + ` Or connect another runner (${others}) in Settings → AI connections, then try again.`;
  }
  return parts.map((p) => `저장된 ${p.name} 연결 방식(${p.stored})은 더 이상 제공되지 않습니다${p.offered.length ? ` — 설정 → AI 연결에서 ${p.name}를 ${p.offered.join('·')}${ro(p.offered.at(-1))} 다시 연결하세요` : ''}.`).join(' ')
    + ` 또는 다른 러너(${others})를 연결한 뒤 다시 말을 걸어 주세요.`;
};

export const RUNNER_AUTH = {
  // claude 웹 브리지(webConnect)는 철회(2026-07-18) — 구세대 엔드포인트 교환이 러너가 거절하는
  // 비 oat01 토큰을 저장해 "연결됨인데 전 턴 401"을 만들었다(실측). CLAUDE_CODE_OAUTH_TOKEN은
  // 공식 규격상 `claude setup-token`으로만 발급 — UI는 붙여넣기 안내로 일원화(WEB_OAUTH 주석 참조).
  // claude hostUsable: "이 컴퓨터 로그인 사용" 옵트인 지원. 단 codex/gemini(파일 자격)와 달리 claude는
  // 키체인 보관이라, SDK가 그 키체인을 열 수 있는 환경에서만 유효하다 — 일반 node(상주/웹/dev)에서는
  // SDK query()가 호스트 Claude Code 로그인으로 인증됨을 실측(2026-07-19). 데스크톱 번들(ARGO_STANDALONE)의
  // 재서명 node는 키체인 ACL이 막아 "Not logged in" 회귀를 낸 전례가 있어, claude host는 non-standalone에서만
  // 노출한다(claudeHostAllowed). 데스크톱은 setup-token 원클릭이 정식 경로.
  // claude = 구독 전용(oauth 토큰 붙여넣기·이 컴퓨터 로그인). API 키는 claude-api(2026-12-09 분리) — 옛 claude apikey 자격은 creds.mjs claudeSplitView가 claude-api로 읽는다.
  claude: { methods: ['oauth'], oauthPrefix: 'sk-ant-oat01-', oauthPasteable: true, oauthEnv: 'CLAUDE_CODE_OAUTH_TOKEN', hostUsable: true, keyUrl: 'https://claude.ai/settings' },
  // 자동 선택 순서상 claude 바로 뒤 — 구독이 없거나 막히면 API 키로 대신 답한다(대신 답함 안내는 기존 fellBack 경로). 접두는 sk-ant-(키 종류가 늘어도 저장이 막히지 않게 — 판정은 verifyRunnerCred)
  'claude-api': { methods: ['apikey'], apikeyPrefix: 'sk-ant-', oauthPasteable: false, hostUsable: false, keyUrl: 'https://console.anthropic.com/settings/keys' },
  codex: { methods: ['apikey', 'oauth'], apikeyPrefix: 'sk-', oauthPasteable: false, webConnect: true, hostUsable: true, keyUrl: 'https://platform.openai.com/api-keys', connect: { bin: 'codex', loginArgs: ['login'], statusArgs: ['login', 'status'], ok: /Logged in/i } },
  gemini: { methods: ['apikey'], apikeyPrefix: '', oauthPasteable: false, webConnect: false, hostUsable: false, keyUrl: 'https://aistudio.google.com/apikey' }, // 신규 연결은 API 키만(2026-09-06) — 기존 oauth·host 자격은 runnerStatus가 '재연결 필요(제공되지 않는 방식)'로 표시(2R MEDIUM-1)
  glm: { methods: ['apikey'], apikeyPrefix: '', oauthPasteable: false, keyUrl: 'https://z.ai/manage-apikey/apikey-list' },
  kimi: { methods: ['apikey'], apikeyPrefix: '', oauthPasteable: false, keyUrl: 'https://platform.moonshot.ai/console/api-keys' }, // 접두사 무차단(GLM 관례) — 리전·미래 키 형식 변화에 저장이 막히지 않게, 판정은 verifyRunnerCred가
  deepseek: { methods: ['apikey'], apikeyPrefix: '', oauthPasteable: false, keyUrl: 'https://platform.deepseek.com/api_keys' }, // 접두사 무차단(GLM·Kimi 관례), 판정은 verifyRunnerCred(/user/balance)
  openrouter: { methods: ['apikey'], apikeyPrefix: '', oauthPasteable: false, keyUrl: 'https://openrouter.ai/keys' }, // BYOK 단일(설계 2026-07-27) — OAuth·크레딧 대행 안 함
  // Grok — BYOK(키)와 BYOA(계정 로그인) 둘 다. 계정 로그인은 **기기 코드**라 콜백 리스너가 없다:
  // 상주(launchd 백그라운드)·헤드리스 VPS·포트 선점 환경에서 루프백 도달성 문제 자체가 안 생긴다
  // (v0.1.38에서 겪은 그 문제 — #223). webConnect를 켜 기존 "버튼 → 링크 → 폴링" UI를 그대로 쓰고,
  // deviceCode 플래그로 라우트가 기기 코드 분기를 탄다. 붙여넣을 코드가 없으니 oauthPasteable은 false.
  // 접두사는 걸지 않는다(GLM·Kimi 관례) — 키 형식이 바뀌면 저장부터 막혀 사용자가 손 쓸 데가 없다. 판정은 verifyRunnerCred가.
  grok: { methods: ['apikey', 'oauth'], apikeyPrefix: '', oauthPasteable: false, webConnect: true, deviceCode: true, keyUrl: 'https://console.x.ai' },
  // antigravity: 자격이 OS 키링(파일 아님)이라 붙여넣기·API키·웹 브리지 전부 불가 — 호스트 로그인
  // 옵트인이 유일한 경로다(agy가 GEMINI_API_KEY를 무시함은 공식 문서 확인). keyUrl은 설치·로그인 안내.
  // **정의 순 = pickRunner 자동 선택 순 — 반드시 맨 끝**: 키링이라 로그인 여부를 파일로 판정할 수 없는
  // 유일한 러너로 authed가 낙관값이다. 검증된 자격보다 앞에 두면 미로그인 antigravity가 동작하는
  // 러너를 선점해 러너 미지정 크루의 전 턴이 타임아웃으로 죽는다(분리 검수 H1 실증 2026-07-27).
  antigravity: { methods: ['oauth'], apikeyPrefix: '', oauthPasteable: false, hostUsable: true, keyUrl: 'https://antigravity.google/docs/cli/install' },
};

/** exclude 정규화(내부) — 문자열 하나·목록·null을 전부 목록으로. exclude 계약(무엇이 유효한 제외
    입력인가)이 이 한 줄에 산다 — 소비자마다 따로 강제 조정하면 갈라진다(이 레포 전례: 위 공유 판정의
    소비자별 임계 분리 사고). 생산자(excludeWith)와 소비자(pickRunner)가 같은 정의를 본다. */
const asList = (exclude) => (Array.isArray(exclude) ? exclude : exclude ? [exclude] : []);

/** 자가치유 누적 제외 목록 — 방금 죽은 러너를 이전 제외 목록에 더한다(pickRunner exclude 계약의 생산자).
    목록이 재시도마다 1개씩 늘어 러너 수(≤7)로 자연 종료되므로, 자가치유의 **종료성이 이 함수에 걸려
    있다**: 받은 목록을 버리고 [runner]로 좁히면 프레임마다 앞의 실패를 잊어 무한 핑퐁이 된다.
    단수 1회 제한이던 시절엔 claude 401 → codex 실패에서 끝나 멀쩡한 3번째 러너가 시도조차 못 받았다
    (oneshot=#192, 트래픽이 더 많은 chat=#197). 두 경로가 이 함수를 공유한다. (export: 회귀 테스트용) */
export function excludeWith(prev, runner) {
  return [...asList(prev), runner];
}

/** 러너 선택(순수) — st = runnerStatus 결과. 반환 { runner, fellBack, available, credButNoCli? }.
    가용 = **사장이 명시적으로 연결한 자격(유효)뿐** — 호스트 로그인 흔적의 자동 사용(스캐빈징)은
    하지 않는다(유건 지시 2026-07-19: 감지는 안내로만, 연결은 사장이. 실사용: 스테일/키체인 접근 불가
    호스트 흔적이 '연결중'으로 오표시되고 유효한 Codex를 밀어내 턴 사망). 호스트 로그인을 쓰려면
    "이 컴퓨터 로그인 사용" 옵트인(host 타입 자격)으로 연결한다 — 그때부터 connected로 잡힌다.
    무효(invalid) 자격은 가용이 아니다(게이트 anyRunnerUsable과 판정 일치).
    want = 크루 지정 러너(null이면 무선호 — 첫 연결 러너를 대체 고지 없이 쓴다).
    exclude = 방금 인증 실패한 러너(자가 치유 재시도 시 제외). (export: 회귀 테스트용) */
export function pickRunner(st, want, exclude = null, { defaultRunner = null } = {}) {
  const skip = new Set(asList(exclude));
  const usable = (id) => !!st[id]?.company.connected && !st[id]?.company.invalid && !skip.has(id);
  // 명시 지정(want)은 숨김 러너도 존중한다 — 이미 gemini로 굳힌 크루는 계속 돈다. 자동 선택(기본 러너·순서 폴백)만 숨김 제외.
  // 자격 축 — 자동 선택은 그 러너가 **저장된 자격 종류로 실제로 돌 수 있을 때만**(분리 검수 H1: gemini 숨김 해제로 oauth 자격 회사의 자동 크루가
  // Google이 막은 구독 CLI 경로로 유도됐다). 명시 지정(want)은 종전대로 자격 종류를 묻지 않는다 — 이미 그 러너로 굳힌 크루는 계속 돈다.
  const credAutoOk = (id) => { const type = st[id]?.company?.type; const m = RUNNER_AUTH[id]; return !type || !m || m.methods.includes(type) || (type === 'host' && !!m.hostUsable); };
  const autoUsable = (id) => usable(id) && !isHiddenRunner(id) && credAutoOk(id);
  if (want && usable(want)) return { runner: want, fellBack: false, available: true };
  // Claude 계열 대체(2026-12-09 구독·API 키 분리) — 카드가 claude인데 구독 칸에 연결이 아예 없고 API 키(claude-api)만 있으면, 분리 전에는 같은 claude 칸의
  // API 키로 돌던 회사다. 같은 모델·같은 실행이라 대체로 치지 않는다(카드 모델을 지우지 않고 「대신 답함」을 매 턴 붙이지 않는다). 구독이 있는데
  // 막히거나(invalid) 이번 턴에서 인증 실패로 뺀(exclude) 경우는 아래 일반 대체 — 사용자가 알아야 하는 전환이다.
  const famWant = want ?? (defaultRunner === 'claude' ? 'claude' : null);
  if (famWant === 'claude' && !st.claude?.company?.connected && !skip.has('claude') && usable('claude-api')) return { runner: 'claude-api', fellBack: false, available: true };
  // ponytail: 회사 기본 러너 — "자동일 때 이 러너부터"(K1 해소, 유건 제보 2026-08-08: Grok만
  // 연결했는데 하드코딩 순서가 claude를 먼저 잡는다). 가용하면 우선, 아니면 기존 순서 폴백.
  if (defaultRunner && autoUsable(defaultRunner)) return { runner: defaultRunner, fellBack: !!want, available: true };
  const ids = Object.keys(RUNNER_AUTH);
  const next = ids.find(autoUsable);
  if (next) return { runner: next, fellBack: !!want, available: true }; // 무선호(want=null)는 대체가 아니다
  // 아무 러너도 없음 — 호출부가 안내 에러를 만든다(원래 러너 반환은 에러 문구용).
  // credButNoCli — 자동 조달 도입으로 "자격은 있는데 CLI가 없어 차단"이 사라져 항상 빈 배열이다.
  // 필드는 소비처(chat/oneshot의 안내 분기) 호환으로 유지 — 미래에 조달 불가 플랫폼이 생기면 되살린다.
  return { runner: want ?? 'claude', fellBack: false, available: false, credButNoCli: [] };
}

/** 자동(카드에 러너 미지정) 크루가 실제로 받을 러너 id — 턴과 같은 판정(pickRunner, 폴백 순서 포함).
    /api/runners가 이 값을 autoRunnerId로 내려주고 크루 카드가 CLI 경고 판정에 쓴다(검수 PR #209 L4:
    클라가 폴백 순서를 복제하면 갈라진다). 라우트가 아니라 코어에 두는 이유: 라우트 파일은 auth 계층
    (next/headers)에 묶여 Next 밖 단위 테스트가 열 수 없다 — 판정은 코어, 라우트는 배선만.
    defaultRunner = 회사 기본 러너(company.json) — resolveRunner와 같은 인자를 받아야 판정이 안 갈린다(K37).
    (export: 회귀 테스트용) */
export function autoRunnerOf(company, defaultRunner = null) {
  const auto = company ? pickRunner(company, null, null, { defaultRunner }) : null;
  return auto?.available ? auto.runner : null;
}

/** claude OAuth 토큰 형식 안내(순수) — 형식이 다른 값(웹 브리지 교환 산출물·setup-token 중간 인증
    코드 오입력)이 저장을 통과한 뒤 모든 턴이 401로만 드러나던 것을 저장 시점에 잡는다
    (실측 2026-07-18: 92자 비접두사 값 저장 → 전 턴 "401 Invalid authentication credentials").
    반환: null(정상) | 사용자 안내 문자열. (export: 회귀 테스트용) */
/** 자가치유가 인증 실패 러너를 전부 제외해 실행할 곳이 없을 때의 정직한 문구.
    기존 "하나도 연결돼 있지 않습니다"는 방금 연결한 사용자에게 거짓이 된다 — Grok 실사용 제보
    (2026-08-06): 연결 직후 401(토큰 만료·갱신 실패 등)로 제외되자 '러너 없음'을 받았다.
    chat·oneshot 두 갈래가 같은 문구를 쓴다(#855604d "실행 갈래가 둘이면 갈래마다 세라").
    (export: 회귀 테스트용 — 순수 함수) */
export function authExcludedNoRunnerMsg(excluded, lang = 'ko') {
  const names = (excluded ?? []).map((id) => RUNNERS[id]?.name ?? id).join('/');
  return lang === 'en'
    ? `${names} is connected but hit an authentication error this turn, and no other runner is connected. Check ${names} in Settings → AI connections (reconnect if it keeps happening), or connect another runner.`
    : `${names} 러너가 연결돼 있지만 인증 오류로 이번 턴에서 제외됐고, 연결된 다른 러너가 없습니다. 설정 → AI 연결에서 ${names} 상태를 확인하고(반복되면 다시 연결) 또는 다른 러너를 연결해 주세요.`;
}

export function oauthFormatError(runner, value, lang = 'ko') {
  const prefix = RUNNER_AUTH[runner]?.oauthPrefix;
  if (!prefix || String(value ?? '').trim().startsWith(prefix)) return null;
  return lang === 'en'
    ? `That value isn't a Claude OAuth token. Run claude setup-token in your terminal and paste the token it prints at the end — it starts with ${prefix}. (The code shown in the browser is an intermediate value you paste into the terminal, not here.)`
    : `이 값은 Claude OAuth 토큰이 아닙니다. 터미널에서 claude setup-token 을 실행해 마지막에 출력되는 ${prefix} 로 시작하는 토큰을 붙여넣어 주세요. (브라우저에 표시되는 인증 코드는 터미널에 넣는 중간 단계 값이지, 여기 넣는 값이 아닙니다.)`;
}
