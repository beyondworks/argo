// 원격 모델 카탈로그 오버레이 — 벤더가 모델을 추가·폐기·개명해도 **앱 발행 없이** 따라간다.
//
// 왜(2026-09-05): Argo의 RUNNERS 모델 목록은 catalog.mjs 하드코딩이라 벤더 변경 하나에 범프→CI→공증→
// 발행(1.5시간·유건만 가능)이 통째로 필요했다. Hermes는 hermes_cli/model_catalog.py가 원격 매니페스트
// (20분 TTL·디스크 캐시·실패 시 stale 유지)를 받고, OpenClaw는 매니페스트의 modelIdNormalization으로
// 별칭·폐기 id를 현행 id로 정규화한다(extensions/anthropic/claude-model-refs.ts). 둘을 합쳐 이식했다.
//
// 계약(스키마 1): { schema:1, runners: { <runnerId>: { add?:[{id,label,gated?,free?}], retire?:[id], alias?:{old:new} } } }
//  · add.free — 무료 배지·무료 폴백(원샷·브리지) 판정에 쓴다. 없으면 구버전 앱은 대체 무료 모델을 무배지로 보여 유료를 고를 수 있다(2차 검수 MEDIUM-1).
//  · add    — 카탈로그에 없는 모델을 끝에 붙인다(같은 id가 이미 있으면 무시 — 코드가 정본)
//  · retire — 그 id를 목록에서 뺀다(지정돼 있던 크루는 chat.mjs가 modelFallback으로 고지)
//  · alias  — 사용자가 고른/카드에 적힌 옛 id를 현행 id로 바꾼다(normalizeModelId — 저장·실행 양쪽)
// 실패는 절대 던지지 않는다: 원격 불가면 디스크 캐시, 그것도 없으면 오버레이 없음(코드 목록 그대로).
// 원격은 우리가 이미 통제하는 채널(argo-agent 릴리스 자산)이다 — 타사 URL을 믿지 않는다.
import { readFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { RUNNERS, OPENROUTER_DEFAULT_MODEL, OPENROUTER_ONBOARD_MODEL, RETIRED_MODEL_ALIASES } from './catalog.mjs';
import { writeJsonAtomic } from '../jsonstore.mjs';
import { DEFAULT_CONTEXT_TOKENS } from '../engine/compact.mjs';
import { loadFoundModels, modelsToAdd } from './found-models.mjs'; // CLI가 알려 준 새 모델 — 앱 발행 없이 선택지에 더한다

export const SCHEMA = 1;
/** 원격 카탈로그에 칸을 실어도 되는 러너 — v0.1.129까지의 앱이 아는 러너만. 그 판들의 validateOverlay는 모르는 러너 칸이 하나라도 있으면 오버레이
    전체를 버린다(폐기 별칭이 옛 앱에서 모두 사라진다). 생성(scripts/gen-model-catalog.mjs)과 발행 관문(scripts/release-assets.mjs)이 같이 쓴다.
    새 러너(deepseek, 2026-12-08)는 넣지 않는다 — 별칭이 필요해지면 그 판들이 충분히 사라진 뒤 더한다. */
export const OVERLAY_RUNNERS_V1 = Object.freeze(['claude', 'codex', 'gemini', 'antigravity', 'kimi', 'openrouter', 'grok', 'glm']);
export const CATALOG_TTL_MS = 20 * 60_000; // Hermes DEFAULT_TTL_MINUTES = 20과 같은 값
export const REMOTE_CATALOG_URL = 'https://github.com/beyondworks/argo-agent/releases/latest/download/model-catalog.json';
export const cacheFile = () => join(process.env.ARGO_CACHE_DIR || join(homedir(), '.argo', 'cache'), 'model-catalog.json');

let mem = { at: 0, overlay: null }; // 프로세스 내 캐시 — TTL 안에서는 디스크·네트워크를 안 본다
export function _resetForTest() { mem = { at: 0, overlay: null }; }
export const currentOverlay = () => mem.overlay;

const isId = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
/** 스키마 검증(순수) — 모양이 틀리면 null(부분 수용 없음: 잘못된 오버레이가 목록을 반쯤 바꾸는 것이 더 위험). */
export function validateOverlay(o) {
  if (!o || typeof o !== 'object' || o.schema !== SCHEMA || !o.runners || typeof o.runners !== 'object') return null;
  const runners = {};
  for (const [rid, spec] of Object.entries(o.runners)) {
    // 이 판이 모르는 러너 칸은 건너뛴다(앞으로 붙는 러너 대비). 예전엔 오버레이 전체를 버려, 새 러너(deepseek, 2026-12-08)를 실은 카탈로그를 받은
    // 옛 앱이 다른 러너의 폐기 별칭까지 잃었다. 아는 러너의 칸 모양이 틀리면 그대로 전체 거절(부분 수용 없음).
    if (!Object.hasOwn(RUNNERS, rid)) continue;
    if (!spec || typeof spec !== 'object') return null;
    const add = Array.isArray(spec.add) ? spec.add : [];
    const retire = Array.isArray(spec.retire) ? spec.retire : [];
    const alias = spec.alias && typeof spec.alias === 'object' ? spec.alias : {};
    if (!add.every((m) => m && isId(m.id) && (m.label === undefined || typeof m.label === 'string'))) return null;
    if (!retire.every(isId)) return null;
    if (!Object.entries(alias).every(([a, b]) => isId(a) && isId(b))) return null;
    runners[rid] = {
      add: add.map((m) => ({ id: m.id.trim(), label: typeof m.label === 'string' && m.label.trim() ? m.label.trim() : m.id.trim(), ...(m.gated ? { gated: true } : {}), ...(m.free ? { free: true } : {}) })),
      retire: retire.map((s) => s.trim()),
      alias: Object.fromEntries(Object.entries(alias).map(([a, b]) => [a.trim(), b.trim()])),
    };
  }
  return { schema: SCHEMA, runners };
}

/** 코드 목록 + 오버레이 → 유효 목록(순수). 기본 모델('')은 항상 보존. retire가 add보다 먼저(둘 다 있으면 add가 이긴다 = 되살림 의도). */
export function applyOverlay(runnerId, models, overlay) {
  const spec = overlay?.runners?.[runnerId];
  if (!spec) return models;
  const retired = new Set(spec.retire ?? []);
  const out = (models ?? []).filter((m) => m.id === '' || !retired.has(m.id));
  const have = new Set(out.map((m) => m.id));
  for (const m of spec.add ?? []) if (!have.has(m.id)) { out.push(m); have.add(m.id); }
  return out;
}
/** 모델 목록·별칭·폐기 대체표를 볼 러너 — claude-api(API 키)는 claude와 같은 모델을 쓰므로 claude 칸을 본다.
    원격 오버레이 러너 목록(OVERLAY_RUNNERS_V1)에는 넣지 않는다(옛 앱이 모르는 칸이 있으면 오버레이 전체를 버린다). */
export const catalogRunner = (id) => (id === 'claude-api' ? 'claude' : id);
/** 유효 목록 — 코드 + 원격 오버레이 + (ws를 주면) 그 회사 계정에서 CLI가 알려 준 새 모델. */
export function effectiveModels(runnerId, overlay = mem.overlay, ws = null) {
  const id = catalogRunner(runnerId);
  const models = applyOverlay(id, RUNNERS[id]?.models ?? [], overlay);
  // CLI가 알려 준 새 모델은 맨 뒤에(첫 항목 = 러너 전환 기본값은 그대로). 폐기·별칭 처리된 id는 되살리지 않는다.
  const extra = modelsToAdd(runnerId, ws, models, (m) => !!overlay?.runners?.[id]?.retire?.includes(m) || normalizeModelId(id, m, overlay) !== m);
  return extra.length ? [...models, ...extra] : models;
}
/** 모델 컨텍스트 창(토큰) — 코드 카탈로그(catalog.mjs)의 ctx 값, 없으면 보수적 기본값(네이티브 압축 기준 — engine/compact.mjs).
    원격 오버레이 add 항목은 ctx를 싣지 않는다(validateOverlay가 id·label·gated·free만 받는다) — 오버레이로 들어온 모델은 기본값. CLI가 알려 준 모델은 CLI의 값. */
export function contextWindowFor(runnerId, modelId, overlay = mem.overlay, ws = null) {
  const n = Number(effectiveModels(runnerId, overlay, ws).find((m) => m.id === modelId)?.ctx);
  return Number.isFinite(n) && n >= 8000 ? n : DEFAULT_CONTEXT_TOKENS;
}
/** 옛 id → 현행 id(순수). 원격 alias가 먼저, 없으면 코드 대체표(RETIRED_MODEL_ALIASES — 원격 없이도 폐기 모델을 옮긴다), 둘 다 없으면 그대로.
    체인은 1단만(a→b→c는 명시적으로 a→c로 쓰게 — 순환 방지). 표 조회는 자기 속성만('toString' 같은 id가 객체 기본 속성을 받지 않게). */
const ownGet = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
const retiredEntry = (runnerId, id) => ownGet(ownGet(RETIRED_MODEL_ALIASES, catalogRunner(runnerId)), id);
export function normalizeModelId(runnerId, id, overlay = mem.overlay) {
  runnerId = catalogRunner(runnerId);
  const s = typeof id === 'string' ? id.trim() : '';
  if (!s) return s;
  return ownGet(ownGet(overlay?.runners, runnerId)?.alias, s) ?? retiredEntry(runnerId, s)?.to ?? s;
}
/** 대체표로 옮겨진 카드의 강도(순수) — 강도가 비어 있으면 옛 모델의 서버 기본(대체표 effort)을, 그 밖에는 받은 값 그대로.
    gpt-5.5(서버 기본 medium) → 5.6 Sol(서버 기본 low)처럼 옮기기만 하면 말없이 얕아지는 것을 막는다(분리 검수 MEDIUM, 2026-10-09).
    직접 고른 강도·원래 그 모델을 고른 카드·옮겨지지 않은 id(원격이 자기 자신으로 되살린 경우 포함)는 건드리지 않는다.
    소비자: chat.mjs(크루 턴 — 실제로 옮긴 모델로 돌 때만), persona.mjs(카드 저장 — 옮겨 저장할 때 강도도 같이 남겨 다음 턴에도 같게). */
export function retiredModelEffort(runnerId, wantedId, effort, overlay = mem.overlay) {
  if (String(effort ?? '').trim()) return effort;
  const s = typeof wantedId === 'string' ? wantedId.trim() : '';
  const old = s ? retiredEntry(runnerId, s)?.effort : '';
  return old && normalizeModelId(runnerId, s, overlay) !== s ? old : '';
}
/** 화면용 별칭표(순수) — 옛 id → 지금 실행되는 id. 코드 대체표 위에 원격 alias(원격이 먼저 — normalizeModelId와 같은 순서).
    편집 화면이 목록 밖 저장값을 '목록에 없음(기본 모델)'이 아니라 실제로 도는 모델로 말하게 /api/runners가 싣는다. */
export function modelAliases(runnerId, overlay = mem.overlay) {
  runnerId = catalogRunner(runnerId);
  const code = ownGet(RETIRED_MODEL_ALIASES, runnerId) ?? {};
  const remote = ownGet(ownGet(overlay?.runners, runnerId), 'alias') ?? {};
  return { ...Object.fromEntries(Object.entries(code).map(([from, e]) => [from, e.to])), ...remote };
}
/** 카탈로그 밖 OpenRouter 모델의 강등 목적지 — chat(크루 턴)·oneshot(첫 영입·기억 정리)이 같은 관문을 쓴다(2차 검수 MEDIUM-2).
    무료(:free) id는 무료(온보딩 기본)로, 유료는 유료 기본으로 — 무료↔유료 티어 선을 코드가 넘지 않게(1차 검수 H-1: 죽은 무료 모델의
    크루가 claude-haiku로 조용히 강등돼 잔액 0이면 매 턴 402). 목적지 상수도 alias를 지나고, alias 목적지가 유효 목록에 없으면
    (add 누락 — 사고 대응의 흔한 실수) 같은 티어의 첫 유효 모델로 — 없는 id가 벤더로 나가지 않게. */
export function openrouterFallbackModel(wanted, overlay = mem.overlay) {
  const free = /:free$/i.test(String(wanted ?? '').trim());
  const base = free ? OPENROUTER_ONBOARD_MODEL : OPENROUTER_DEFAULT_MODEL;
  const fb = normalizeModelId('openrouter', base, overlay);
  if (isKnownModel('openrouter', fb, overlay) && fb !== '') return fb;
  return effectiveModels('openrouter', overlay).find((m) => m.id !== '' && (free ? m.free : !m.free))?.id ?? base;
}

/** 턴이 실제로 보낼 모델(순수) — 크루 턴(chat.mjs)·원샷(oneshot.mjs)이 같은 판정을 쓰는 한 곳. 러너별 기본값(sdkModel 등)은 호출부가 eff가 빈 값일 때 채운다.
    explicit = 카드 모델 또는 이 턴만의 지정(modelOverride) — 있으면 항상 이것(회사 기본보다 우선).
    회사 기본 모델(company.defaultModel, 설정 → 기본 러너·모델, 2026-12-08 유건 "설정쪽에서 기본 러너와 모델 선택해놓는 기능 넣어줘")은
    지정이 없고, 러너를 바꿔 돌지 않았고(fellBack 아님), **실제로 도는 러너가 회사 기본 러너와 같을 때만** 쓴다 — 기본 러너가 미연결이라 다른 러너로
    돌면 그 러너에 남의 모델 id가 가지 않게. noCompany = 게이트 모델 강등 재시도처럼 회사 기본을 다시 고르면 안 되는 턴.
    저장 뒤 단종·제거된 값도 카드 모델과 같은 길(alias → 유효 목록 → 아니면 러너 기본 + modelFallback 고지)을 지난다.
    반환 { raw(정규화 전 원래 값), want(alias 적용), eff(보낼 모델, ''=러너 기본), modelFallback(고지 | null), source('agent'|'company'|'') } */
export function resolveTurnModel(runner, { explicit = '', fellBack = false, defaultRunner = null, defaultModel = '', noCompany = false, ws = null } = {}, overlay = mem.overlay) {
  const ex = typeof explicit === 'string' ? explicit.trim() : '';
  const co = !ex && !fellBack && !noCompany && typeof defaultRunner === 'string' && defaultRunner && runner === defaultRunner && typeof defaultModel === 'string' ? defaultModel.trim() : '';
  const raw = ex || co;
  const want = normalizeModelId(runner, raw, overlay);
  const known = !!(want && effectiveModels(runner, overlay, ws).some((m) => m.id === want));
  const eff = fellBack ? '' : (known ? want : '');
  const modelFallback = (!fellBack && want && !known) ? { wanted: want, runner, ...(co ? { source: 'company' } : {}) } : null;
  return { raw, want, eff, modelFallback, source: ex ? 'agent' : co ? 'company' : '' };
}

/** 회사 기본 모델 저장 검증(순수) — PUT /api/companies/:ws가 쓴다. runner = 이번 요청의 defaultRunner(보냈으면) 또는 저장된 값.
    '' = 러너 기본(항상 통과). 단종 id는 대체 id로 저장, 모르는 id·기본 러너 없음은 거절. 반환 { ok:true, model } | { ok:false, code } */
export function validateCompanyDefaultModel(runner, model, overlay = mem.overlay, ws = null) {
  if (model === null || model === '') return { ok: true, model: '' };
  if (typeof model !== 'string' || model.length > 200) return { ok: false, code: 'company_default_model_invalid' };
  const s = model.trim();
  if (!s) return { ok: true, model: '' };
  if (typeof runner !== 'string' || !runner) return { ok: false, code: 'company_default_model_no_runner' };
  const n = normalizeModelId(runner, s, overlay);
  if (!n || !effectiveModels(runner, overlay, ws).some((m) => m.id === n)) return { ok: false, code: 'company_default_model_invalid' };
  return { ok: true, model: n };
}

/** 이 id가 그 러너에서 유효한가(순수) — ''(기본)은 항상 유효. alias 적용 후 판정. */
export function isKnownModel(runnerId, id, overlay = mem.overlay) {
  const n = normalizeModelId(runnerId, id, overlay);
  return n === '' || effectiveModels(runnerId, overlay).some((m) => m.id === n);
}

async function readCache() {
  try { return validateOverlay(JSON.parse(await readFile(cacheFile(), 'utf8'))); } catch { return null; }
}

/** 오버레이 로드 — 메모리(TTL) → 디스크 → 원격. 원격 성공 시 디스크 갱신. 어떤 실패도 던지지 않는다.
    주입(fetchImpl·now·ttlMs·url)은 테스트 전용. 반환은 오버레이 또는 null(코드 목록 그대로 쓰라는 뜻). */
export async function loadRemoteCatalog({ fetchImpl = globalThis.fetch, now = Date.now(), ttlMs = CATALOG_TTL_MS, url = process.env.ARGO_MODEL_CATALOG_URL || REMOTE_CATALOG_URL, timeoutMs = 8000 } = {}) {
  await loadFoundModels(); // 디스크 stat 1회 — 새로 받은 목록이 있을 때만 읽는다
  // TTL은 오버레이 유무와 무관(분리 검수 MEDIUM-1): null(자산 미게시·오프라인·방화벽 = 기본 상태)에서도 TTL 안에는
  // 재요청하지 않는다 — 종전엔 null이면 매 턴·매 /api/runners 호출마다 원격 fetch(8s 상한)가 나갔다.
  if (mem.at !== 0 && now - mem.at < ttlMs) return mem.overlay;
  if (mem.overlay === null && mem.at === 0) { // 첫 호출 — 디스크 캐시로 즉시 채운다(원격은 아래서 시도)
    const disk = await readCache();
    if (disk) mem = { at: 0, overlay: disk };
  }
  // 'off' = 네트워크 차단 스위치(테스트·오프라인 운영). 주입 fetchImpl은 테스트 의도이므로 통과시킨다.
  if (process.env.ARGO_MODEL_CATALOG === 'off' && fetchImpl === globalThis.fetch) { mem.at = now; return mem.overlay; }
  try {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const fresh = validateOverlay(await r.json());
    if (!fresh) throw new Error('invalid overlay schema');
    mem = { at: now, overlay: fresh };
    try { await mkdir(join(cacheFile(), '..'), { recursive: true }); await writeJsonAtomic(cacheFile(), fresh); } catch { /* 캐시 실패는 무해 */ }
    return fresh;
  } catch (e) {
    // stale 유지(Hermes 규칙) — 시각만 갱신해 TTL 동안 재시도 폭주를 막는다. 로그는 1회성 경고 없이 디버그.
    mem.at = now;
    return mem.overlay;
  }
}
