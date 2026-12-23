// 러너 자격(BYOK/BYOA) — 회사·계정 스코프 저장/로드·시드·env 조립(sdkEnvFor)·자격 검증.
// (runners.mjs 관심사 분리 2026-07-28)

import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../jsonstore.mjs';
import { WS_ROOT, paths } from '../workspace.mjs';
import { withDirLock } from '../mutex.mjs';
import { exists, homeEnv, scrubServerSecrets, seedAuthFile, credHash, HEALTH_FILE_NAME } from './shared.mjs';
import { RUNNER_AUTH, GROK_DEFAULT_MODEL, isClaudeRunner } from './catalog.mjs';
import { claudeConfigEnv } from './claude-config.mjs';
import { provisionCodexCli } from './codex.mjs';
import { dropFoundModels } from './found-models.mjs';
import { provisionGeminiCli, geminiTurnHome, probeGeminiSubscription } from './gemini.mjs';
import { nativeRunnerEnabled } from '../engine/native-flags.mjs';
import { GEMINI_DEFAULT_BASE } from '../engine/gemini-wire.mjs';
import { CODEX_BACKEND_BASE, OPENAI_API_BASE } from '../engine/responses-wire.mjs';
import { parseCodexAuth, accessExpiring, accountIdOf, jwtClaims, refreshCodexTokens, readCliCodexAuth, cliAuthCandidates, mergeCodexAuth, codexHeaders, REFRESH_TIMEOUT_MS } from './codex-oauth.mjs';

/** codex 토큰 회전 락 — 최대 보유 = 리프레시 (1 + CLI 반입 후보 수)회 × REFRESH_TIMEOUT_MS(=24초). 불변식 셋(C13): stale > 최대 보유(2R N1: 아니면 대기자가
    잔재로 오판해 락을 탈취 → 같은 refresh 토큰 2회 교환 = 'Already Used' 재현), timeout > 최대 보유(1R MEDIUM-2: 옆 턴 503), timeout ≥ stale(3R NEW-2: 크래시 잔재는
    대기자가 포기하기 전에 회수돼 턴이 진행). stale은 mutex 기본값과 같은 30초 — 잔재 회수 지연을 늘리지 않는다. */
export const CODEX_LOCK_TIMEOUT_MS = 50_000;
export const CODEX_LOCK_STALE_MS = 30_000;
export const codexLockMaxHoldMs = () => (1 + cliAuthCandidates('x').length) * REFRESH_TIMEOUT_MS;
import { grokAccessToken, grokExpired, grokNeedsRefresh, refreshGrokTokens } from './grok.mjs';

/** Kimi(Moonshot) — GLM과 동일한 Anthropic 호환 엔드포인트 방식(SDK가 그대로 탄다).
    베이스: api.moonshot.ai/anthropic (Claude Code 연동 공식 경로, 2026-07 문서 확인). */
/** Anthropic 호환(비 Anthropic) 엔드포인트용 SDK 격리 env — 실측 2026-09-03(OpenRouter 무료 모델 E2E):
    ① 호스트 `~/.claude`(Claude Code 로그인·설정)가 있으면 SDK CLI가 제3자 base로 가는 요청에 인증 헤더를 빼고
       190초를 재시도한 뒤 401 "Missing Authentication header"를 낸다 → Argo가 "인증 실패"로 오분류해 폴백.
       CLAUDE_CONFIG_DIR을 회사별 격리 폴더로 주면 1.6초에 통과(HOME은 그대로 — host 옵트인 러너는 건드리지 않는다).
    ② CLI 2.1.x가 기본으로 켜는 도구 검색(deferred tools)은 "Anthropic-compatible provider endpoints that implement
       deferral"에서만 받는다 — OpenRouter/minimax는 400. ENABLE_TOOL_SEARCH=false로 끈다(Anthropic 본가 claude 러너는 그대로).
    ⚠ 실측 축은 **OpenRouter/minimax 하나뿐**이다 — glm·kimi·grok은 같은 SDK 배관이라 같은 처방을 걸었을 뿐
      실엔드포인트 확인은 미검증이다(검수 LOW-4, "확인 못 한 축은 완료 보고에 넣지 않는다").
    codex-home-<ws>·gemini-home-<ws>와 같은 자리(~/.argo/)에 둔다. */
let __compatMkdirWarned = false;
export function compatSdkEnv(scope = 'host') {
  // 접두로 네임스페이스를 가른다 — wsId와 호스트 폴백 이름이 한 공간에 섞이면 슬러그가 'host-glm'인
  // 회사가 호스트 폴백 버킷과 같은 폴더(세션·대화 전사본이 쌓이는 곳)를 쓴다. WS_ID_RE가 그 이름을
  // 허용하므로 실제로 가능하다(검수 LOW-2, room-* 예약어 선례와 같은 계열).
  // 호스트 폴백(glmEnv·kimiEnv)은 **배포 전역 스코프**다 — 이 함수가 동기라 wsId를 못 받는다.
  // main(전원이 ~/.claude 공유)보다는 좁지만 회사별은 아니다(검수 LOW-3).
  const dir = join(homedir(), '.argo', `claude-config-${scope}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (e) {
    // 읽기 전용 FS 등 — 없으면 CLI가 만든다. 완전 침묵이면 못 만드는 홈에서 단서가 0이라 1회만 남긴다.
    if (!__compatMkdirWarned) { __compatMkdirWarned = true; console.warn(`[argo] 호환 러너 격리 폴더 생성 실패(계속 진행): ${e?.code ?? e?.message ?? e}`); }
  }
  return { ENABLE_TOOL_SEARCH: 'false', CLAUDE_CONFIG_DIR: dir };
}

export const kimiEnv = () => ({
  ...scrubServerSecrets(process.env, 'kimi'),
  ...compatSdkEnv('hostfb-kimi'),
  ANTHROPIC_BASE_URL: process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/anthropic',
  ANTHROPIC_AUTH_TOKEN: process.env.KIMI_API_KEY ?? '',
  ANTHROPIC_API_KEY: '',
  CLAUDE_CODE_OAUTH_TOKEN: '', // claude 분기와 대칭 — Anthropic 구독 토큰이 제3자 향 턴에 남지 않게(감사 2026-07-20)
});
/** DeepSeek — Kimi와 같은 Anthropic 호환 배관. 베이스 api.deepseek.com/anthropic(Aimee runner-providers.ts와 같은 주소). */
export const deepseekEnv = () => ({
  ...scrubServerSecrets(process.env, 'deepseek'),
  ...compatSdkEnv('hostfb-deepseek'),
  ANTHROPIC_BASE_URL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic',
  ANTHROPIC_AUTH_TOKEN: process.env.DEEPSEEK_API_KEY ?? '',
  ANTHROPIC_API_KEY: '',
  CLAUDE_CODE_OAUTH_TOKEN: '',
});
export const glmEnv = () => ({
  ...scrubServerSecrets(process.env, 'glm'),
  ...compatSdkEnv('hostfb-glm'), // scrub 뒤에 — 호스트 env의 CLAUDE_CONFIG_DIR(예: Claude Code 안에서 실행)이 격리를 덮지 않게
  ANTHROPIC_BASE_URL: process.env.GLM_BASE_URL || 'https://api.z.ai/api/anthropic',
  ANTHROPIC_AUTH_TOKEN: process.env.GLM_API_KEY ?? '',
  ANTHROPIC_API_KEY: '',
  CLAUDE_CODE_OAUTH_TOKEN: '', // claude 분기와 대칭(감사 2026-07-20)
});

// ── 회사별 러너 자격(BYOK/BYOA) — 일반 사용자가 호스트 CLI 로그인 없이도 어떤 러너든 굴리게 한다.
// 회사 루트 .secrets.json의 runners.{id} = { type:'apikey'|'oauth', value } 에 보관.
// 시크릿이므로 (a) API 응답·로그엔 마스킹만, (b) cryptoOn이면 봉투 암호문으로 동기화됨(secretbox).
/** 계정 스코프 — 회사 생성 전(온보딩)에 연결한 러너 자격의 저장 대상. **사용자별로 격리**한다.
    파일: WS_ROOT/.account-secrets-{uid}.json (uid = 인증 사용자 id, 로컬 무인증 모드는 'local').
    .sync-credentials.json과 같은 계층 — 워크스페이스 동기화 제외, 기기 로컬.
    격리 불변식: 회사 자격(회사 .secrets.json)은 guardCompany의 ownerId로 교차접근이 막히지만
    계정 자격은 회사 이전 스코프라 그 가드가 없다. 그래서 파일 자체를 uid로 나눠, 공유 WS_ROOT +
    다중 쿠키 사용자 배포(AUTH_ON·非TENANT·기기세션 없음)에서도 A의 자격이 B에게 시드되지 않게 한다.
    '@'는 paths()의 wsId 검증(WS_ID_RE)을 통과하지 않아 일반 워크스페이스와 충돌하지 않는다. */
const ACCOUNT_PREFIX = '@account:';
/** uid를 파일명 안전 형태로 — supabase user.id(UUID)·'local'만 허용, 이상값은 'local'로 격리(경로 탈출 차단). */
const safeUid = (uid) => (/^[a-z0-9-]{1,64}$/.test(String(uid ?? '').toLowerCase()) ? String(uid).toLowerCase() : 'local');
/** 계정 스코프 토큰 — 라우트가 currentUser().id(또는 로컬 'local')로 만들어 저장/조회 함수에 wsId 자리로 넘긴다. */
export const accountScope = (uid) => `${ACCOUNT_PREFIX}${safeUid(uid)}`;
const isAccountScope = (wsId) => typeof wsId === 'string' && wsId.startsWith(ACCOUNT_PREFIX);
const secretsFile = (wsId) => {
  if (isAccountScope(wsId)) {
    const uid = safeUid(wsId.slice(ACCOUNT_PREFIX.length)); // accountScope를 안 거친 직접 호출도 재검증
    return join(WS_ROOT, `.account-secrets-${uid}.json`);
  }
  return join(paths(wsId).root, '.secrets.json');
};

// 레거시 계정 파일(사용자 스코프 도입 전 무스코프 .account-secrets.json) → local 스코프로 1회 이관.
// accountScope('local') 로드 때만 트리거되므로 로컬 무인증 모드에서만 실행된다(인증 모드의 무스코프
// 파일은 소유자 불명이라 건드리지 않는다 — 그 경우 재연결 유도). 프로세스당 1회.
let legacyAccountMigrated = false;
async function migrateLegacyAccountFile() {
  if (legacyAccountMigrated) return;
  legacyAccountMigrated = true;
  const legacy = join(WS_ROOT, '.account-secrets.json');
  const scoped = join(WS_ROOT, '.account-secrets-local.json');
  if ((await exists(legacy)) && !(await exists(scoped))) await rename(legacy, scoped).catch(() => {});
}

async function loadSecrets(wsId) {
  if (wsId === accountScope('local')) await migrateLegacyAccountFile();
  // 자격(키·토큰)은 유실이 치명적 — 손상 시 조용히 호스트 계정으로 폴백(오과금)하지 않고
  // readJson이 .corrupt 백업 후 throw(1회 명시 실패 → 다음 로드는 빈 상태로 자가치유, UI엔 미연결로 노출)
  const s = await readJson(secretsFile(wsId), {});
  // 레거시 마이그레이션: 옛 { claude:"key" } → API 키 자격(claude-api)
  if (typeof s.claude === 'string' && s.claude.trim() && !s.runners?.claude && !s.runners?.['claude-api']) {
    s.runners = { ...(s.runners ?? {}), 'claude-api': { type: 'apikey', value: s.claude.trim() } };
  }
  if (!s.runners) s.runners = {};
  s.runners = claudeSplitView(s.runners);
  return s;
}

/* ── Claude 구독·API 키 분리(유건 2026-12-09 「클로드는 구독도 연결하고 api도 연결할 수 있게 해줘.」) ──
   claude = 구독(oauth·host), claude-api = API 키. 옛 판은 claude 칸 하나에 둘 중 하나를 저장했다(apikey면 type 'apikey').
   읽기(claudeSplitView): claude 칸의 apikey는 claude-api로 본다(claude-api 칸이 이미 있으면 그쪽이 정본) — claude 칸에서는 뺀다(구독이 아니다).
   쓰기(claudeLegacyMirror): claude-api가 있고 claude 칸이 비어 있으면 claude 칸에 같은 API 키를 남긴다 — 동기화로 같은 파일을 받는
   옛 판 앱(claude 칸만 안다)이 API 키 연결을 잃지 않게. 구독을 연결하면 claude 칸은 구독이 되고(옛 판도 구독으로 돈다) 거울은 사라진다.
   파일 모양은 옛 판과 같아 이관·되돌리기에 따로 할 일이 없다(옛 판으로 내려도 claude 칸이 그대로 읽힌다). (export: 회귀 테스트용) */
export function claudeSplitView(runners) {
  const r = { ...(runners ?? {}) };
  const c = r.claude;
  if (c && credType(c.type) === 'apikey') {
    if (!r['claude-api']?.value) { const { mirrorOf: _m, ...rest } = c; r['claude-api'] = rest; }
    delete r.claude;
  }
  return r;
}
export function claudeLegacyMirror(runners) {
  const r = { ...(runners ?? {}) };
  if (r['claude-api']?.value && !r.claude?.value) r.claude = { ...r['claude-api'], type: 'apikey', mirrorOf: 'claude-api' };
  return r;
}

/** 회사에 저장된 러너 자격 — { type, value } | null. */
/** 자격 type 정규화 — 'apikey' | 'oauth' | 'host'. host = "이 컴퓨터 CLI 로그인 사용" 명시 옵트인 마커
    (codex/gemini=파일 자격, antigravity=OS 키링이라 host 옵트인이 유일 경로, claude=키체인이라 non-standalone에서만 — RUNNER_AUTH.hostUsable·hostOptInAllowed 참조).
    자동 스캐빈징 금지(유건 지시 2026-07-19): 호스트 로그인은 감지돼도 사장이 이 마커로 옵트인해야만 쓴다.
    2026-10-15 유건 승인 예외: 같은 계정 codex 구독 회복 — 이미 codex 구독(oauth)으로 연결한 회사가 같은 ChatGPT 계정의 더 새 로그인만 반입한다(reabsorbCodexFromHost). */
const credType = (t) => (t === 'oauth' ? 'oauth' : t === 'host' ? 'host' : 'apikey');

export async function loadRunnerCred(wsId, runner) {
  const c = (await loadSecrets(wsId)).runners?.[runner];
  return c && typeof c.value === 'string' && c.value.trim() ? { type: credType(c.type), value: c.value.trim() } : null;
}

/** 러너 자격 저장 — 원자적. 다른 러너·필드는 보존. 레거시 claude 필드는 정리. */
export async function saveRunnerCred(wsId, runner, type, value) {
  if (!RUNNER_AUTH[runner]) throw new Error('알 수 없는 러너');
  if (runner === 'claude' && credType(type) === 'apikey') runner = 'claude-api'; // 옛 화면·계정 시드가 claude에 API 키를 넣어도 API 키 자격으로(구독 칸을 덮지 않는다)
  // 크로스 프로세스 잠금(불변식 B, 2026-09-05) — 상주·앱 사이드카·grok 갱신·동기화가 같은 .secrets.json을
  // read-modify-write 한다. 인프로세스 withLock만으론 다른 프로세스의 lost-update를 못 막는다(기기 세션
  // 사망 #429·codex refresh-token 재사용 충돌과 같은 클래스). Hermes _auth_store_lock(flock)과 같은 자리.
  await withDirLock(`${secretsFile(wsId)}.lockd`, async () => {
    const s = await loadSecrets(wsId); // 락 안에서 최신을 읽는다
    const { claude, ...rest } = s; // 레거시 평문 필드 제거
    // savedAt = 이 자격을 저장·갱신한 시각 — 데크 배너가 이보다 오래된 "로그인 만료" 턴 기록을 무시한다(다시 로그인하면 배너가 바로 걷힌다, #980 LOW-2).
    // 모든 연결 경로(설정 AI 연결·CLI 로그인 흡수·원클릭·웹 브리지·계정→회사 복사·토큰 갱신)가 이 함수를 지나므로 시각도 여기 하나에서 남긴다.
    rest.runners = claudeLegacyMirror({ ...rest.runners, [runner]: { type: credType(type), value: String(value).trim(), savedAt: new Date().toISOString() } });
    await writeJsonAtomic(secretsFile(wsId), rest);
  });
  // 격리 홈 리셋 — 재연결 시 이전 토큰 파일이 새 자격을 가리지 않게(runnerCredEnv가 재생성).
  // 계정 스코프엔 실행 홈이 없다(온보딩 저장용 — 실행은 회사 wsId로) — 스킵.
  if (!isAccountScope(wsId)) {
    // 재연결 = 검진 상태 초기화(옛 백오프·실패 표시가 새 자격에 붙지 않게 — 검수 LOW). 동적 import: 순환 회피
    await import('../runner-health.mjs').then((m) => m.clearHealthEntry(wsId, runner)).catch(() => {});
    await dropFoundModels(runner, wsId); // 계정이 바뀌었을 수 있다 — 옛 계정의 모델 목록을 버린다
    if (runner === 'codex') await rm(join(homedir(), '.argo', `codex-home-${wsId}`), { recursive: true, force: true }).catch(() => {});
    if (runner === 'gemini') await rm(join(homedir(), '.argo', `gemini-home-${wsId}`), { recursive: true, force: true }).catch(() => {});
  }
  // 연결 즉시 실행기 워밍업 — 첫 턴이 다운로드를 기다리지 않게(백그라운드, 실패는 턴 시점 조달이 재시도).
  // 모든 연결 경로(회사 키·계정 키·웹 브리지)가 이 함수를 지나므로 여기가 단일 관문이다.
  if (runner === 'gemini' && credType(type) !== 'apikey') provisionGeminiCli().catch(() => {}); // API 키 자격은 네이티브 — CLI를 안 띄우므로 조달 불필요(검수 L4)
  if (runner === 'codex') provisionCodexCli().catch(() => {}); // ~100MB — 연결 시점에 미리 받아 첫 턴 대기 제거
}

/** 러너 자격 제거 — 다른 러너는 유지. 격리 홈도 함께 지운다: 연결 해제 후에도 auth.json에 평문
    키가 0600으로 남아 있었다(검수 — env 주입 시절엔 apikey가 디스크에 자격 파일을 안 만들었으니
    auth.json 전환이 새로 연 표면). saveRunnerCred의 리셋과 대칭. */
export async function clearRunnerCred(wsId, runner) {
  // save와 같은 락(분리 검수 MEDIUM-4): 한쪽만 잠그면 save↔clear 경합의 lost-update가 그대로 남는다(불변식 B 반쪽).
  await withDirLock(`${secretsFile(wsId)}.lockd`, async () => {
    const s = await loadSecrets(wsId);
    const { claude, ...rest } = s;
    if (rest.runners) delete rest.runners[runner];
    rest.runners = claudeLegacyMirror(rest.runners); // claude-api를 지우면 거울도 사라진다(claude 칸이 구독이면 그대로)
    await writeJsonAtomic(secretsFile(wsId), rest);
  });
  if (!isAccountScope(wsId)) {
    await dropFoundModels(runner, wsId);
    if (runner === 'codex') await rm(join(homedir(), '.argo', `codex-home-${wsId}`), { recursive: true, force: true }).catch(() => {});
    if (runner === 'gemini') await rm(join(homedir(), '.argo', `gemini-home-${wsId}`), { recursive: true, force: true }).catch(() => {});
  }
}

/** 온보딩 시드 — 회사 생성 전 그 사용자의 계정 스코프에 연결한 자격을 새 회사로 복사한다.
    uid = 회사를 만든 사용자(로컬 모드 'local'). 계정 자격은 남겨 다음 회사도 시드받는다(온보딩 1회 = 전 회사 혜택).
    예외: codex 구독(oauth)은 이동 — refresh 토큰이 1회용 회전형이라 사본을 여럿 두면 한 회사가 회전하는 순간
    나머지가 소비된 토큰이 된다("refresh token already used" 실측). 첫 회사만 받고 이후 회사는 미연결로 보인다.
    회사에 이미 있는 러너는 덮지 않는다. */
export async function seedRunnerCreds(wsId, uid) {
  const acct = await loadSecrets(accountScope(uid)).catch(() => ({ runners: {} }));
  let seeded = 0;
  for (const [id, c] of Object.entries(acct.runners ?? {})) {
    if (!RUNNER_AUTH[id] || typeof c?.value !== 'string' || !c.value.trim()) continue;
    if (await loadRunnerCred(wsId, id)) continue;
    if (id === 'codex' && credType(c.type) === 'oauth') {
      // 이동은 계정 잠금 안에서 "읽고 지우기"를 한 번에 — 같은 계정의 회사 생성이 겹치면 둘 다 스냅샷을 읽고 각자 저장해 회전형 토큰이 복제됐다(분리 검수 2026-09-22 HIGH, K24 잔여)
      const moved = await takeAccountCred(uid, 'codex');
      if (!moved) continue; // 다른 회사가 먼저 가져갔다
      await saveRunnerCred(wsId, id, moved.type, moved.value).catch(async (e) => { await saveRunnerCred(accountScope(uid), id, moved.type, moved.value).catch(() => {}); throw e; }); // 저장 실패면 계정에 되돌린다(자격 유실 방지)
    } else {
      await saveRunnerCred(wsId, id, c.type, c.value);
    }
    seeded += 1;
  }
  return seeded;
}

/** 계정 스코프 자격을 잠금 안에서 꺼내며 지운다(원자적 이동용) — 이미 없으면 null. clearRunnerCred와 같은 잠금·같은 쓰기 모양. */
async function takeAccountCred(uid, runner) {
  const scope = accountScope(uid);
  return withDirLock(`${secretsFile(scope)}.lockd`, async () => {
    const s = await loadSecrets(scope);
    const c = s.runners?.[runner];
    if (!c || typeof c.value !== 'string' || !c.value.trim()) return null;
    const { claude, ...rest } = s;
    delete rest.runners[runner];
    rest.runners = claudeLegacyMirror(rest.runners); // 다른 러너를 꺼내 저장해도 claude-api의 옛 판용 거울을 유지(독립 검수 MED-1)
    await writeJsonAtomic(secretsFile(scope), rest);
    return c;
  });
}

/** 마스킹 — 접두사만(보안 규칙). 평문은 어디에도 남기지 않는다. */
export const maskCred = (v) => (v ? `${v.slice(0, 6)}***` : '');

/** 붙여넣은 자격 정규화 — 키·토큰은 공백·개행을 절대 포함하지 않으므로 내부 혼입분을 제거한다.
    터미널 80칸에서 108자 setup-token은 줄바꿈돼 보이고, 복사 방식에 따라 개행이 값에 섞인다
    (실사용 2026-07-20 신고: 접두사는 멀쩡해 형식검사를 통과 → 검증만 거절 → '저장만'이 깨진 토큰을
    '연결됨'으로 저장 → 전 턴 API 오류). 유효 토큰의 검증 통과는 실측 확인(키체인 토큰 200).
    JSON 블롭('{' 시작 — codex/gemini oauth 내부 형식)은 trim만(문자열 값 보존). (export: 회귀 테스트용) */
export const normalizePastedCred = (value) => {
  const s = String(value ?? '').trim();
  return s.startsWith('{') ? s : s.replace(/\s+/g, '');
};

/** 러너 실행에 주입할 env(부분) — 회사 자격이 있으면 러너 종류에 맞는 변수로. 없으면 null(호스트 자격 폴백=회귀 0).
    반환: { env, home } — env=주입 변수 dict, home=회사 자격 격리 홈 경로(codex는 apikey·oauth 모두
    auth.json 경유 — env 키 주입('clean')은 CLI가 안 읽어 폐기 2026-07-26). */
/** Codex 구독 액세스 토큰 확보 — 만료 임박(120초 스큐)이면 락 안에서 최신 자격을 다시 읽고(다른 프로세스가 먼저 갱신했을 수 있다) 리프레시 뒤 저장.
    리프레시가 재로그인 계급이면 CLI 파일(~/.codex/auth.json)의 더 새로운 refresh 토큰을 1회 반입해 재시도(Hermes _recover_codex_tokens_from_cli). */
export async function ensureCodexAccess(wsId, cred, { fetchImpl = globalThis.fetch } = {}) {
  let t = parseCodexAuth(cred.value);
  if (!t) throw Object.assign(new Error('codex oauth credential is not an auth.json payload'), { authExpired: 'codex' });
  if (!accessExpiring(t.access_token)) return t;
  // 락 대기·stale 상한은 최대 보유(리프레시 (1+후보 수)회 × 상한)보다 길게 — 짧으면 옆 턴이 ELOCKTIMEOUT 원문으로 죽거나(1R MEDIUM-2) 잔재로 오판해 탈취한다(2R N1)
  return withDirLock(`${secretsFile(wsId)}.lockd`, async () => {
    const latest = parseCodexAuth((await loadSecrets(wsId)).runners?.codex?.value ?? '') ?? t;
    if (!accessExpiring(latest.access_token)) return latest; // 다른 프로세스가 방금 갱신
    const persist = async (raw, next) => {
      const json = mergeCodexAuth(raw, next); const s = await loadSecrets(wsId);
      // 회전된 새 refresh 토큰을 못 남기면 옛 토큰은 이미 소비돼 이후 갱신이 영구 실패한다 — 조용한 no-op 금지(검수 LOW-6)
      if (!s.runners?.codex) throw Object.assign(new Error('codex credential was removed during token refresh — reconnect'), { authExpired: 'codex' });
      // savedAt도 새로 — 갱신(또는 CLI 파일 반입)이 성공했다는 것은 자격이 살아 있다는 뜻이라 데크의 옛 "로그인 만료" 배너를 걷는다(saveRunnerCred·grok 갱신과 같은 기준, #984 검수 LOW-1)
      s.runners.codex = { ...s.runners.codex, value: json, savedAt: new Date().toISOString() };
      s.runners = claudeLegacyMirror(s.runners); // loadSecrets가 claudeSplitView로 거울을 떼고 읽으므로 저장 시 다시 붙여 옛 판 호환 유지(독립 검수 MED-1)
      await writeJsonAtomic(secretsFile(wsId), s); return parseCodexAuth(json);
    };
    // 토큰 확보(리프레시 → 실패 시 CLI 파일 반입)와 저장(persist)을 분리한다 — 저장 실패(자격 삭제)를 리프레시 실패로 오인해 CLI 반입까지 타지 않게.
    // 일시 장애(네트워크·타임아웃·5xx — 인증도 한도도 아님)는 grok 선례와 같이: 액세스 토큰이 **실제로** 아직 살아 있으면(스큐 없이 exp > now) 쓰던 토큰으로 진행하고
    // 진짜 만료면 503 계급으로 던진다(2R N2: 생 'fetch failed'는 자가치유·재연결 안내 어디에도 안 걸려 사용자가 원문을 봤다). null next = 저장 없이 그대로.
    const transient = (err) => err?.transient === true || Number(err?.status) >= 500; // 명시 화이트리스트 — 영구 4xx(invalid_client 등)·형식 오류는 일시 장애가 아니다(3R NEW-3)
    const keepOrThrow = (err) => {
      if (!accessExpiring(latest.access_token, 0)) { console.warn(`[argo] codex 토큰 리프레시 일시 실패 — 아직 만료 전이라 쓰던 토큰으로 진행: ${String(err?.message || err).slice(0, 100)}`); return { raw: latest.raw, next: null }; }
      throw Object.assign(new Error(`API Error: 503 codex token refresh failed and the access token has expired — retry shortly (${String(err?.message || err).slice(0, 100)})`), { status: 503, cause: err });
    };
    const got = await (async () => {
      try { return { raw: latest.raw, next: await refreshCodexTokens(latest.refresh_token, { fetchImpl }) }; }
      catch (e) {
        if (e?.quota) throw e; // 한도(429)는 그대로(재로그인 안내 금지)
        if (transient(e)) return keepOrThrow(e);
        if (!e?.authExpired) throw e; // 영구 4xx·형식 오류 — CLI 반입으로 풀리지 않으니 원문 계급 그대로
        // CLI 파일이 더 새 토큰을 쥐고 있다 — 격리 홈(Argo의 codex CLI 턴이 회전시킨 곳) → 호스트 ~/.codex 순으로 1회씩 반입(쓰기 금지, MEDIUM-3).
        // 호스트 개인 로그인을 가져오면 그쪽 CLI 세션이 회전으로 깨질 수 있다 — 경고 로그로 남긴다.
        for (const file of cliAuthCandidates(wsId)) {
          const cli = await readCliCodexAuth(file);
          if (!cli || cli.refresh_token === latest.refresh_token) continue;
          console.warn(`[argo] codex 토큰 리프레시 실패 — CLI 파일에서 1회 반입(${file.includes('.argo') ? '격리 홈' : '호스트 ~/.codex — 그쪽 로그인이 회전될 수 있음'})`);
          try { return { raw: cli.raw, next: await refreshCodexTokens(cli.refresh_token, { fetchImpl }) }; }
          catch (e2) { if (e2?.quota) throw e2; if (transient(e2)) return keepOrThrow(e2); if (!e2?.authExpired) throw e2; }
        }
        throw Object.assign(new Error('codex subscription login expired — reconnect'), { authExpired: 'codex', cause: e });
      }
    })();
    return got.next ? await persist(got.raw, got.next) : latest;
  }, { timeoutMs: CODEX_LOCK_TIMEOUT_MS, staleMs: CODEX_LOCK_STALE_MS }).catch((e) => { if (e?.code !== 'ELOCKTIMEOUT') throw e; throw Object.assign(new Error('API Error: 503 codex credential lock held too long (another turn may be refreshing, or a stale lock is being reclaimed) — retry shortly'), { status: 503, cause: e }); });
}

/** 같은 계정 codex 구독 회복(2026-10-15 유건 승인 예외, 위 credType 주석) — 회사 codex 구독 로그인이 인증 실패로 막혔을 때, 이 컴퓨터의
    codex 로그인(~/.codex/auth.json)이 **같은 ChatGPT 계정**이고 **살아 있는**(액세스 토큰 만료 전) **더 새 로그인**이면 회사 자격으로 반입한다.
    반입 = saveRunnerCred(저장 시각 savedAt 갱신 → 데크 배너 해제, 검진 판정·격리 홈 리셋). 반환: 반입했으면 true.
    반입하지 않는 경우: 회사 자격이 codex 구독이 아님(apikey·host·없음)·계정을 모름/다름·호스트 로그인 없음/만료·이미 같은 토큰(더 새것 없음 — 같은 실패에 두 번 반입하지 않는다).
    네트워크 호출 없음(리프레시하지 않는다 — 호스트 refresh 토큰을 Argo가 회전시키지 않게). 반입 뒤 Argo의 codex 턴이 그 refresh 토큰을 회전시키면
    호스트 CLI 세션이 다시 로그인을 요구할 수 있다 — 그래서 반입할 때 경고 로그를 남긴다(ensureCodexAccess CLI 반입과 같은 위험). */
export async function reabsorbCodexFromHost(wsId, { home = homedir() } = {}) {
  const cred = await loadRunnerCred(wsId, 'codex');
  if (!cred || cred.type !== 'oauth') return false;
  const cur = parseCodexAuth(cred.value);
  const host = await readCliCodexAuth(join(home, '.codex', 'auth.json'));
  if (!cur || !host) return false;
  const acct = accountIdOf(cur);
  if (!acct || accountIdOf(host) !== acct) return false; // 다른 계정(또는 모름) — 반입하지 않는다(연결 방식·계정·과금 불변)
  if (accessExpiring(host.access_token, 0)) return false; // 호스트 로그인도 만료 — 살아 있는 로그인만
  // **엄격히 더 새것**만 — 호스트 액세스 토큰의 만료(exp)가 회사 자격과 격리 홈(Argo codex CLI가 회전시킨 곳)보다 늦어야 한다. "다르기만 하면" 반입하면
  // Argo가 갱신해 둔 유효한 회사 자격을 터미널의 더 오래된(이미 회전돼 죽은 refresh) 토큰으로 덮어써 codex가 막힌다(#1027 검수 1 MEDIUM-1). 같은 토큰도 여기서 걸러진다(무한 반입 없음).
  const expOf = (t) => Number(jwtClaims(t?.access_token)?.exp) || 0;
  const isolated = await readCliCodexAuth(cliAuthCandidates(wsId, home)[0]);
  if (!(expOf(host) > Math.max(expOf(cur), expOf(isolated)))) return false;
  console.warn(`[argo] codex 구독 로그인 회복 — 이 컴퓨터의 같은 계정 codex 로그인을 회사 자격으로 반입(${wsId}). 이후 Argo가 토큰을 갱신하면 터미널 codex가 다시 로그인을 요구할 수 있다`);
  await saveRunnerCred(wsId, 'codex', 'oauth', JSON.stringify(host.raw));
  return true;
}

/** 저장된 자격의 종류만(apikey·oauth·host·null) — 턴 분기(isCliTurn)가 러너 종류 옆에 자격 축을 본다. */
export async function runnerCredType(wsId, runner) { return (await loadRunnerCred(wsId, runner))?.type ?? null; }

export async function runnerCredEnv(wsId, runner, opts = {}) {
  const cred = await loadRunnerCred(wsId, runner);
  if (!cred) return null;
  // 턴 전 자격 판정 — 전 러너(불변식 A, 2026-09-05). 검진(30분) 또는 직전 턴(markRunnerAuthFail)이 "이 자격은
  // 인증 실패"로 확정했고 그 뒤 자격이 안 바뀌었으면(지문 일치) **실행하지 않는다**. OpenClaw cli-backend.ts의
  // "An expired token here … must fail loudly. OpenClaw did not start the run"과 같은 불변식. 종전엔 만료
  // 토큰으로 일단 쏘고 벤더 400/401을 정규식으로 사후 매칭했고, 그것이 상주 실패 1위(OAuth 만료 9건)였다.
  //  · host 마커는 원격 판정 대상이 아니다(검진과 같은 계약) · 재연결(saveRunnerCred)은 엔트리를 지워 새 자격은
  //    게이트를 안 탄다 · 파일 없음·손상·지문 불일치는 통과 — 게이트가 멀쩡한 자격을 막는 것이 최악의 실패다.
  //  · 표면은 chat.mjs의 authExpired 갈래가 이미 그린다(runnerAuthNotice) — grok 게이트(#372)와 같은 신호.
  if (cred.type !== 'host') {
    const entry = await readJson(join(paths(wsId).root, HEALTH_FILE_NAME), {}).then((s) => s?.[runner] ?? null).catch(() => null);
    if (entry?.ok === false && entry.reason === 'auth' && entry.credHash && entry.credHash === credHash(cred.value)) {
      // 같은 계정 codex 구독 회복이 게이트보다 먼저 — 반입하면 판정이 지워지고(saveRunnerCred) 새 자격으로 다시 고른다(한 번뿐: 반입 뒤 같은 토큰이면 더 반입하지 않는다)
      if (runner === 'codex' && cred.type === 'oauth' && !opts.reabsorbed && await reabsorbCodexFromHost(wsId).catch(() => false)) return runnerCredEnv(wsId, runner, { reabsorbed: true });
      throw Object.assign(new Error(`${runner} credential known-invalid since ${new Date(Number(entry.at) || 0).toISOString()} — not started`), { authExpired: runner, knownInvalid: true });
    }
  }
  // gemini는 host 옵트인도 격리 HOME으로 실행한다(아래 geminiTurnHome) — codex(CODEX_HOME)·SDK(settingSources:[])와
  // 달리 gemini는 HOME 전역 config(GEMINI.md·save_memory·전 도구)를 상속해 테넌트 격리가 없었다. host는 로그인만 빌리고
  // 나머지는 격리한다. 그래서 아래 일반 host→null 분기보다 먼저 처리한다.
  if (runner === 'gemini') {
    // API 키 자격은 Argo 엔진(네이티브) — Google AI Studio generateContent 와이어(ARGO_WIRE=gemini, engine/gemini-wire.mjs). CLI를 띄우지 않으므로 격리 HOME도 불필요.
    // ARGO_NATIVE_RUNNERS=none이면 종전대로 CLI에 GEMINI_API_KEY로 넘긴다(폴백 보존).
    if (cred.type === 'apikey' && nativeRunnerEnabled('gemini')) {
      return { env: { ARGO_WIRE: 'gemini', GEMINI_API_KEY: cred.value, GEMINI_BASE_URL: process.env.GEMINI_BASE_URL || GEMINI_DEFAULT_BASE }, authType: 'apikey' };
    }
    const g = await geminiTurnHome(wsId, cred);
    if (!g) return null; // host인데 호스트 로그인이 없음 — 폴백 없음(명시 연결 원칙)
    return { env: { ...homeEnv(g.home), ...g.env }, home: g.home, authType: g.authType };
  }
  // host 마커 — 이 컴퓨터 CLI 로그인 경로(codexHome 상속 등)를 명시 옵트인으로 사용. env 주입 없음.
  if (cred.type === 'host') return null;
  const v = cred.value;
  if (runner === 'claude' || runner === 'claude-api') { // claude-api = API 키 자격만(claudeSplitView), claude = 구독(oauth)
    // ANTHROPIC_BASE_URL 고정 — glm·kimi·openrouter·grok는 cred.env에서 base를 항상 명시하는데
    // claude만 빠져 호스트 env의 ANTHROPIC_BASE_URL을 상속했다(검수 D5: 회사 API 키가 제3자
    // 프록시로 나가는 표면 + verify는 api.anthropic.com 고정이라 "검증 초록·턴은 딴 곳"). 오버라이드가
    // 필요하면 ARGO_CLAUDE_BASE_URL로만(호스트 잡음과 분리).
    const base = process.env.ARGO_CLAUDE_BASE_URL || 'https://api.anthropic.com';
    // ANTHROPIC_AUTH_TOKEN 명시 소거(독립 검수 HIGH-1) — 호스트의 타 제공사/프록시 토큰이 Claude SDK 자식 프로세스에 상속·충돌하지 않게
    return cred.type === 'oauth'
      ? { env: { ANTHROPIC_BASE_URL: base, CLAUDE_CODE_OAUTH_TOKEN: v, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } }
      : { env: { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: v, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_AUTH_TOKEN: '' } };
  }
  if (runner === 'glm') {
    // CLAUDE_CODE_OAUTH_TOKEN 명시 소거 — claude 분기와 대칭. Anthropic 구독 토큰이 제3자(z.ai) 향
    // 턴 env에 남으면 자식 프로세스에서 열람 가능(감사 2026-07-20 — scrub 러너 인자와 벨트앤서스펜더).
    return { env: { ...compatSdkEnv(`ws-${wsId}`), ANTHROPIC_BASE_URL: process.env.GLM_BASE_URL || 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: v, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } };
  }
  if (runner === 'kimi') {
    return { env: { ...compatSdkEnv(`ws-${wsId}`), ANTHROPIC_BASE_URL: process.env.KIMI_BASE_URL || 'https://api.moonshot.ai/anthropic', ANTHROPIC_AUTH_TOKEN: v, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } };
  }
  if (runner === 'deepseek') {
    return { env: { ...compatSdkEnv(`ws-${wsId}`), ANTHROPIC_BASE_URL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: v, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } };
  }
  if (runner === 'openrouter') {
    // GLM·Kimi와 동일한 Anthropic 호환 패턴 — BYOK 계열 일반화(설계 2026-07-27).
    // 배관 실측(2026-07-27): 스모크 8/8(tool_use 왕복) + CLI 실요청 65KB(베타 9종·스트리밍) 수용 확인.
    // 출력 상한은 기본으로 걸지 않는다(검수 MEDIUM-2: 다른 러너엔 없는 상한 = 러너 차등 + 긴 답변
    // 절단이 "AI가 대충 답함"으로 읽힘). OpenRouter는 선불제로 max_tokens 선언분만큼 잔액을
    // 선검사(실측 402)하지만, 저잔액은 402 안내문(chat.mjs·oneshot)이 원인·충전처를 알려준다.
    // 운영자가 원하면 env로만 상한 선언(OPENROUTER_MAX_OUTPUT_TOKENS).
    return { env: {
      ...compatSdkEnv(`ws-${wsId}`),
      ANTHROPIC_BASE_URL: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api',
      ANTHROPIC_AUTH_TOKEN: v, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '',
      ...(process.env.OPENROUTER_MAX_OUTPUT_TOKENS ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: process.env.OPENROUTER_MAX_OUTPUT_TOKENS } : {}),
    } };
  }
  if (runner === 'grok') {
    // xAI Anthropic 호환 배관 — GLM·Kimi와 같은 형태(근거·실측은 grok.mjs 머리 주석).
    // BYOK는 키 그대로, BYOA(기기 코드)는 저장된 JSON에서 access_token을 꺼내 같은 자리에 싣는다.
    // **여기가 갱신 지점이다**: 턴 직전이라 만료를 가장 늦게, 가장 확실하게 판정한다.
    let tok = v;
    if (cred.type === 'oauth') {
      let cur = v;
      if (grokNeedsRefresh(cur)) {
        const next = await refreshGrokOnce(wsId, cur);
        if (next) cur = next;
      }
      // 만료 자격 게이트(P0, 2026-08-31) — 갱신 실패여도 **아직 만료 전**(여유 5분 창)이면 쓰던
      // 토큰으로 진행한다(일시적 네트워크 장애가 연결 해제로 둔갑하지 않게 — 기존 원칙 유지, 자격도
      // 안 지운다). 단 **갱신 후에도 만료 상태**(갱신 실패·갱신 불가 포함)면 다르다: 보내봤자 xAI가
      // 400을 주고(실측 2026-08-31 — "제공자가 401을 준다"던 옛 전제는 xAI에 거짓), 그 400은 SDK가
      // 성공 답변으로 삼키기까지 한다. 턴 전에 명시적으로 끊고 표면(chat.mjs)이 authExpired로
      // 사용자 언어 안내를 그린다. 만료시각 없는 구형 값은 grokExpired가 false라 이 게이트를 안 탄다.
      if (grokExpired(cur)) {
        // 병렬 턴 경합 방어(#372 검수 LOW) — 다른 턴이 방금 갱신·저장했다면 내 메모리 사본(cur)만
        // 낡았을 수 있다(이 제품에서 병렬 턴은 흔하다 — 위 refreshGrokOnce 주석). 던지기 전에
        // 디스크에서 1회 재독해 재판정 — 멀쩡한 자격에 "다시 연결" 오안내를 내지 않는다.
        const fresh = (await loadSecrets(wsId).catch(() => null))?.runners?.grok?.value;
        if (!(typeof fresh === 'string' && fresh !== cur && !grokExpired(fresh))) {
          throw Object.assign(new Error('grok token expired and refresh failed'), { authExpired: 'grok' });
        }
        cur = fresh;
      }
      tok = grokAccessToken(cur);
    }
    return { env: { ...compatSdkEnv(`ws-${wsId}`), ANTHROPIC_BASE_URL: process.env.GROK_BASE_URL || 'https://api.x.ai', ANTHROPIC_AUTH_TOKEN: tok, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } };
  }
  if (runner === 'codex' && cred.type !== 'host' && nativeRunnerEnabled('codex')) {
    // P-B(옵트인): Argo가 Responses 와이어로 직접 호출 — apikey는 api.openai.com, oauth(구독)는 ChatGPT 백엔드(Hermes·OpenClaw 동일 경로).
    // 토큰은 Argo가 독립 리프레시(codex-oauth.mjs) — CLI 파일 공유로 생기던 refresh-token 회전 충돌을 끊는다. 정책 위험은 플래그·CLI 폴백으로 격리.
    // 네임스페이스 env(ARGO_*) — OPENAI_BASE_URL은 생태계 공용 이름이라 무관한 프록시 설정이 회사 키를 그쪽으로 보낸다(검수 LOW-3, ARGO_CLAUDE_BASE_URL 선례).
    // 주의: ARGO_CODEX_ENGINE=appserver는 CLI 턴(externalExec) 안의 선택지라 이 플래그를 켠 apikey·oauth 자격에는 도달하지 않는다(host만 CLI) — 검수 LOW-7.
    if (cred.type === 'apikey') return { env: { ARGO_WIRE: 'responses', RESPONSES_BASE_URL: process.env.ARGO_OPENAI_BASE_URL || OPENAI_API_BASE, RESPONSES_TOKEN: v }, authType: 'apikey' };
    const tokens = await ensureCodexAccess(wsId, cred);
    return { env: { ARGO_WIRE: 'responses', RESPONSES_BASE_URL: process.env.ARGO_CODEX_BASE_URL || CODEX_BACKEND_BASE, RESPONSES_TOKEN: tokens.access_token, RESPONSES_HEADERS: JSON.stringify(codexHeaders(tokens)) }, authType: 'oauth' };
  }
  if (runner === 'codex') {
    // apikey·oauth 모두 격리 CODEX_HOME의 auth.json으로 — codex CLI(0.144 실측)는 env OPENAI_API_KEY를
    // 더는 인정하지 않는다. 이전의 env 주입(home:'clean')은 저장 검증(OpenAI 직접 호출)만 통과하고
    // 모든 턴이 "Missing bearer or basic authentication in header" 401이었다(실사용 신고 2026-07-26,
    // 이 맥 재현: env 가짜키 → Missing bearer / auth.json 가짜키 → Incorrect API key = 키가 전달됨).
    // apikey ↔ oauth 전환 시 잔재 상속은 saveRunnerCred가 자격 변경마다 격리 홈을 리셋해 차단한다.
    const dir = join(homedir(), '.argo', `codex-home-${wsId}`);
    await mkdir(dir, { recursive: true, mode: 0o700 }); // 자격 보관 — 소유자만
    // apikey는 codex auth.json의 API 키 형식으로 포장, oauth는 저장된 auth.json 원문 그대로.
    const authJson = cred.type === 'apikey' ? JSON.stringify({ OPENAI_API_KEY: v, tokens: null }) : v;
    // adopt는 oauth에만 — 마커 없는 기존 파일 채택은 CLI가 회전시킨 토큰 보존이 목적이다. apikey는
    // CLI가 갱신할 게 없어 채택할 이유가 없고, 채택하면 rm 실패로 남은 옛 OAuth 잔재가 새 키를 영영
    // 밀어내며 UI만 "연결됨"이 된다(검수 재현 — 2026-07-20 "죽은 자격으로 도는데 연결됨" 계열).
    await seedAuthFile(dir, 'auth.json', authJson, { adopt: cred.type !== 'apikey' }); // 자격 변경(동기화 포함) 시 재시드

    if (!(await exists(join(dir, 'config.toml')))) await writeFile(join(dir, 'config.toml'), '# Argo 회사 자격 codex 홈\n');
    // OPENAI_API_KEY 명시 소거(claude OAuth 대칭) — 호스트/프로세스 env에 API 키가 있으면 미래 CLI가
    // auth.json보다 그 키를 우선할 수 있어 무효·타계정 키로 턴이 실패한다("api키 설정값 우선" 신고 2026-07-24).
    // scrubServerSecrets는 이 키를 codex 소유라 남겨두므로, 여기서 빈 값으로 덮어 auth.json 경로를 보장한다.
    return { env: { OPENAI_API_KEY: '' }, home: dir };
  }
  return null;
}

/* Grok 토큰 갱신은 **한 번에 하나만** 돈다(wsId 단위 in-flight 락).
   병렬 턴(루틴 + 메신저 수신 + 위임 팬아웃은 이 제품에서 흔하다)이 동시에 만료 임박을 보면
   같은 refresh_token으로 각자 교환을 시도한다. 제공자가 RT를 회전시키면 두 번째는 소비된 RT로
   실패하고, 더 나쁜 순서에서는 뒤늦은 저장이 이미 무효화된 RT를 덮어써 **이후 모든 갱신이 영구
   실패**한다("잘 되다가 어느 날부터 grok만 전부 401"). 레포 선례 = devicesession.mjs의 단일 소유자 회전.
   (xAI의 RT 회전 여부는 미검증 — 회전하지 않더라도 이 락은 중복 호출만 줄일 뿐 해가 없다.) */
const grokRefreshing = (globalThis.__argoGrokRefresh ??= new Map()); // wsId → Promise<string|null>
function refreshGrokOnce(wsId, stored) {
  const inflight = grokRefreshing.get(wsId);
  if (inflight) return inflight;
  const p = (async () => {
    const next = await refreshGrokTokens(stored);
    if (next) await saveRunnerCred(wsId, 'grok', 'oauth', next);
    return next;
  })().finally(() => { grokRefreshing.delete(wsId); });
  grokRefreshing.set(wsId, p);
  return p;
}

/** Claude/GLM(SDK) 러너용 완전 env. 프롬프트의 " @경로"가 파일 내용을 모델 요청에 붙이지 못하게 첨부를 끈다.
    CLI는 도구·권한 게이트보다 먼저 첨부를 만들어 canUseTool·훅으로는 못 막고, 손님·채널 글과 마켓 제3자 원문이 프롬프트에 들어간다
    (실호출 재현 2026-11-07, 절대·상대 경로 모두). 호스트 값이 덮지 못하게 맨 뒤에 둔다.
    끄면 지연 도구 목록도 사라지므로 SDK 턴은 sdkToolSearchDirective로 찾는 법을 알린다(chat.mjs). 잠금: test/sdk-at-attachment-block.test.mjs */
export async function sdkEnvFor(wsId, runner) {
  return { ...(await sdkBaseEnv(wsId, runner)), CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' };
}

/** 회사 자격 우선, 없으면 기존 폴백(glm은 호스트 GLM_API_KEY, claude는 CLI/env). */
async function sdkBaseEnv(wsId, runner) {
  const cred = await runnerCredEnv(wsId, runner);
  // SDK가 띄우는 Bash/MCP 자식도 서버 시크릿(서비스 키)을 상속하지 않도록 항상 세척된 env를 준다(P1-6).
  // claude 호스트 폴백도 이제 null 대신 세척 env를 반환한다 — 러너 인증(ANTHROPIC_*)은 보존, 크라운주얼만 제거.
  // runner 인자 = 실행 러너 외 제공사 키도 제거(크로스 러너 유출 차단, 감사 2026-07-20).
  // claude 턴은 설정 폴더를 회사별로 격리한다 — 사용자 ~/.claude에 Argo 전사를 남기지 않게(claude-config.mjs). 호스트 env의 CLAUDE_CONFIG_DIR도 덮는다.
  if (cred) return { ...scrubServerSecrets(process.env, runner), ...cred.env, ...(isClaudeRunner(runner) ? claudeConfigEnv(wsId, { tokenCred: true }) : {}) }; // claude-api도 같은 격리 설정 폴더(전사가 ~/.claude에 남지 않게, 구독↔API 키 사이 세션 이어 쓰기)
  if (runner === 'glm') return glmEnv(); // 회사 자격 없으면 호스트 GLM_API_KEY 폴백(glmEnv 자체가 세척됨)
  if (runner === 'deepseek') return deepseekEnv(); // 동일 — 호스트 DEEPSEEK_API_KEY 폴백
  if (runner === 'kimi') return kimiEnv(); // 동일 — 호스트 KIMI_API_KEY 폴백(env 주입 = 명시 옵트인)
  const env = scrubServerSecrets(process.env, runner);
  // claude 호스트 폴백 결정론화(2R 검수 HIGH-2): 구독 토큰과 API 키 env가 공존하면 SDK가 뭘
  // 쓰는지는 SDK 내부 소관이라 판정(billedByType)과 어긋날 수 있다 — 구독 토큰이 있으면 API
  // 키를 소거해 실행을 구독으로 확정한다(한쪽 소거 패턴은 #83과 동일, 방향은 사용자 유리).
  // claude-api는 회사에 저장한 API 키로만 돈다 — 자격이 없으면 호스트 키·구독 토큰을 상속하지 않는다(명시 연결 원칙. claude-api가 ANTHROPIC_API_KEY
  // 소유자라 세척이 남기므로 여기서 비운다). 턴 전 판정(pickRunner)이 미연결 claude-api를 고르지 않으므로 이 길은 방어선이다.
  if (runner === 'claude-api') return { ...env, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_AUTH_TOKEN: '', ...claudeConfigEnv(wsId, { tokenCred: true }) };
  if (runner === 'claude' && env.CLAUDE_CODE_OAUTH_TOKEN) env.ANTHROPIC_API_KEY = '';
  if (runner === 'claude') Object.assign(env, claudeConfigEnv(wsId)); // host·호스트 env 폴백 — 로그인은 종전 자리(윈도우는 격리 안 함)
  return env;
}

/** HTTP 200인데 바디에 인증 실패가 담긴 응답(z.ai/GLM류) 감지 — 순수.
    유효 키의 정상 응답 바디는 success·code 필드가 없어 오탐하지 않는다(유효 키 오거절 방지가 최우선 제약). */
function bodyIndicatesAuthError(body) {
  try {
    const j = JSON.parse(body);
    if (!j || typeof j !== 'object') return false;
    // z.ai/GLM류는 인증 실패를 HTTP 200 바디의 code(401/403)로 알린다. success:false는 레이트리밋·계정정지
    // 등 비인증 실패에도 붙는 제네릭 플래그라 무효 판정 신호로 쓰지 않는다 — 유효 키 오거절 방지가 최우선(검수 HIGH).
    const code = j.code ?? j.error?.code;
    return code === 401 || code === 403 || code === '401' || code === '403';
  } catch { return false; }
}

/** 자격 인증 확인 — 러너별 저비용 검증. { ok:true|false|null }(null=네트워크 불가, 형식만으로 저장 허용). */
export async function verifyRunnerCred(runner, type, value) {
  const v = String(value).trim();
  try {
    if ((runner === 'claude' || runner === 'claude-api') && type === 'apikey') {
      // 턴과 같은 base(runnerCredEnv의 ARGO_CLAUDE_BASE_URL 고정과 대칭) — 검증=실행 동일 경로 원칙
      const cbase = process.env.ARGO_CLAUDE_BASE_URL || 'https://api.anthropic.com';
      const r = await fetch(`${cbase}/v1/models?limit=1`, { headers: { 'x-api-key': v, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'claude' && type === 'oauth') {
      // CLAUDE_CODE_OAUTH_TOKEN 검증 — Bearer + oauth 베타 헤더. 실측(2026-07-18): 무효 토큰에
      // 401 {"type":"authentication_error","message":"OAuth access token is invalid."} — 엔드포인트가
      // Bearer OAuth를 명시적으로 검증한다. 유효 토큰의 200 통과도 실측 확인(2026-07-20, 키체인
      // 실토큰 — oauth 베타 헤더 유무 모두 200). 이제 검증은 저장의 필수 관문이라(무검증 '저장만'
      // 제거) 오탐이 곧 저장 차단이지만, 원클릭(setup-token)도 같은 호출로 게이트해 왔고 양방향
      // 실측이 갖춰져 오탐 위험은 근거 있이 낮다.
      const cbase2 = process.env.ARGO_CLAUDE_BASE_URL || 'https://api.anthropic.com';
      const r = await fetch(`${cbase2}/v1/models?limit=1`, { headers: { authorization: `Bearer ${v}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20' }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'glm') {
      const base = process.env.GLM_BASE_URL || 'https://api.z.ai/api/anthropic';
      const r = await fetch(`${base}/v1/models?limit=1`, { headers: { 'x-api-key': v, authorization: `Bearer ${v}`, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) });
      if (r.status === 401 || r.status === 403) return { ok: false, reason: 'auth' };
      // z.ai(GLM)는 무효 키에도 HTTP 200을 주고 바디에 인증 실패를 담는다({code:401,success:false}) — 실측 2026-07-20.
      // 상태코드만 보면 '연결됨'으로 저장돼 전 호출이 실패한다(거짓 연결). 바디 레벨 에러도 무효로 본다.
      if (bodyIndicatesAuthError(await r.text().catch(() => ''))) return { ok: false, reason: 'auth' };
      return { ok: r.ok ? true : null };
    }
    if (runner === 'kimi') {
      const base = process.env.KIMI_OPENAI_BASE_URL || 'https://api.moonshot.ai/v1';
      const r = await fetch(`${base}/models`, { headers: { authorization: `Bearer ${v}` }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'deepseek') {
      // 읽기 전용 잔액 조회로 키를 판정한다(Orca DeepSeek 계정 칸과 같은 주소 — 토큰을 쓰지 않는다). 잔액 0(is_available false)은
      // 키 문제가 아니라 충전 문제라 저장은 막지 않는다 — 턴의 402 안내가 원인을 말한다.
      const base = process.env.DEEPSEEK_OPENAI_BASE_URL || 'https://api.deepseek.com';
      const r = await fetch(`${base}/user/balance`, { headers: { authorization: `Bearer ${v}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'grok') {
      // ponytail: /v1/messages 최소 호출로 **실대화 가능 여부**까지 확인(유건 제보 2026-08-08:
      // /v1/models는 통과하지만 /v1/messages에서 403 — 표준 SuperGrok이 API 미허용).
      // max_tokens:1 + 짧은 프롬프트로 비용 최소화(프로브 목적). 403 = 등급/크레딧 문제로 분류.
      const base = process.env.GROK_BASE_URL || 'https://api.x.ai';
      const tok = type === 'oauth' ? grokAccessToken(v) : v;
      const r = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        // 프로브 모델 = 실행 기본 모델(GROK_DEFAULT_MODEL). 리터럴로 두면 기본값 승격 때 갈라져 "연결 초록불인데
        // 모든 턴이 죽는" 상태가 된다(분리 검수 #388 MEDIUM-2 — 이 프로브의 도입 목적은 등급 게이트 확인이라
        // 검증 모델 ≠ 실행 모델이면 목적 자체가 무효).
        body: JSON.stringify({ model: GROK_DEFAULT_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
        signal: AbortSignal.timeout(15_000),
      });
      if (r.status === 401) return { ok: false, reason: 'auth' };
      if (r.status === 403) {
        // 403 = 등급 제한(Heavy-only) 또는 크레딧 소진. 사용자에게 사유를 갈라 안내할 수 있도록
        // body에서 코드를 꺼내 본다 — 꺼내지 못해도 ok:false는 확정(연결 거부).
        const body = await r.text().catch(() => '');
        const isCredit = /insufficient.*(credit|balance|fund)|credit.*exhaust/i.test(body);
        return { ok: false, reason: isCredit ? 'credit' : 'tier' };
      }
      if (r.status === 400) {
        // **xAI는 잘못된 키에 400을 준다**(실측 2026-08-26: {"code":"invalid-argument","error":"Incorrect
        // API key provided..."}). 401만 거부하면 "not even a key"까지 통과해 거짓 초록불이 된다
        // (gemini 400 API_KEY_INVALID·glm 200바디와 **같은 계열의 세 번째 구멍** — 불변식 전수 수색
        // 누락, invariant-change-sweep 위반). 단 "Model not found"는 키가 아니라 모델 문제 →
        // 키는 유효로 본다(카탈로그 모델 오류 시 유효 키 오거절 방지, gemini 400 처리와 같은 원칙).
        const body = await r.text().catch(() => '');
        if (/model not found/i.test(body)) return { ok: true }; // 모델 문제 ≠ 키 무효
        // "invalid-argument"는 xAI의 제네릭 400 코드다 — Model not found도 같은 코드를 달고 온다(위
        // 분기가 그 증거). 코드가 아니라 **인증 특정 문구**로만 무효 판정해야 유효 키의 비인증 400을
        // 오거절하지 않는다(적대 검수 2026-08-26 권고 — 무효 키 바디는 "Incorrect API key"를 담는다).
        if (/incorrect api key|invalid[ _-]*api[ _-]*key|api[ _-]*key[ _-]*(?:invalid|not valid)|"code"\s*:\s*"unauthenticated|bad[ _-]*credentials/i.test(body)) return { ok: false, reason: 'auth' };
        return { ok: true }; // 그 밖의 400(요청 형식 등)은 인증과 무관 — 유효로 본다
      }
      return { ok: true }; // 200·기타 4xx는 인증+등급 통과
    }
    if (runner === 'openrouter') {
      // GET /api/v1/key = 키 자체 조회(잔액·한도) — 무효 키는 401. 모델 목록(공개)과 달리 키 유효성을 직접 판정한다.
      const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${v}` }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'codex' && type === 'apikey') {
      const r = await fetch('https://api.openai.com/v1/models?limit=1', { headers: { authorization: `Bearer ${v}` }, signal: AbortSignal.timeout(10_000) });
      return (r.status === 401 || r.status === 403) ? { ok: false, reason: 'auth' } : { ok: true }; // reason:'auth' = 턴 전 게이트·분류표의 열쇠(불변식 A)
    }
    if (runner === 'gemini' && type === 'apikey') {
      const r = await fetch(`${String(process.env.GEMINI_BASE_URL || GEMINI_DEFAULT_BASE).replace(/\/+$/, '')}/models?key=${encodeURIComponent(v)}&pageSize=1`, { signal: AbortSignal.timeout(10_000) }); // 검진과 턴의 목적지는 같아야 한다(검수 L3)
      if (r.status === 401 || r.status === 403) return { ok: false, reason: 'auth' };
      // Google Generative Language API는 무효 키에 HTTP 400 + reason:API_KEY_INVALID를 준다(401 아님) — 실측 2026-07-20.
      // 400을 무조건 무효로 몰면 키와 무관한 요청 오류까지 키 탓이 되므로, 키 무효 신호가 있을 때만 거절한다.
      if (r.status === 400) {
        const body = await r.text().catch(() => '');
        return /API_KEY_INVALID|API key not valid/i.test(body) ? { ok: false, reason: 'auth' } : { ok: null };
      }
      return { ok: r.ok ? true : null };
    }
    if (runner === 'gemini' && type === 'oauth') {
      // 구독 사전 감지(2026-08-31) — 라이선스 없는 계정(워크스페이스 등)이 "연결됨"으로 저장되고
      // 전 턴이 403으로만 죽던 갭. 판정 불가(ok:null)는 기존 관용대로 형식 저장 허용.
      return probeGeminiSubscription(v);
    }
    return { ok: null }; // oauth 토큰·미지원 조합은 형식 검증만
  } catch {
    return { ok: null };
  }
}

// ── 하위호환 얇은 래퍼 (기존 호출부 유지) ──
export const loadClaudeKey = async (wsId) => (await loadRunnerCred(wsId, 'claude'))?.value ?? null;
export const maskClaudeKey = maskCred;
export const claudeEnvFor = (wsId) => sdkEnvFor(wsId, 'claude');

export { loadSecrets, credType }; // 러너 모듈 내부 공용(facade 미노출 — runnerStatus가 쓴다)
