// 설정 › 비밀 값 — 에이전트가 명령에서 환경 변수로 쓰는 사용자 비밀 값(유건 2026-12-09 「설정에 '비밀 값' … Aimee랑 똑같이」).
// 에이미 main/secrets/vault.ts를 옮겼다: 이름 규칙·예약 이름·범위(모두 | 고른 에이전트)·끝 4자(12자 이상일 때만)·마지막 사용 시각·요청 목록.
//
// 저장(회사·기기 로컬):
//   <회사>/.agent-secrets.json = { items:[메타], values:{이름: 암호문}, requests:[], audit:[] } — 파일 모드 0600(jsonstore).
//   값은 AES-256-GCM 암호문이고, 열쇠는 <데이터 루트>/.agent-secrets.key(32바이트, 0600) — 회사 폴더 밖이라 회사 폴더 사본·내보내기·동기화에 열쇠가 같이 실리지 않는다.
//   AAD = 회사 id + 이름 — 다른 칸·다른 회사로 옮긴 암호문은 열리지 않는다.
//   직속 도트 파일 계약(connectors.mjs 머리 주석과 같은 4중 계약): 크루 파일 도구·셸 차단(permission-gate WS_DOT_FILES), 클라우드 내보내기 제외,
//   옵시디언 반입 제외, 0600. 동기화는 명시 제외(sync.mjs EXCLUDE) — 값은 이 기기에만 있고 다른 기기는 그 기기에서 다시 넣는다.
// 값이 나가는 곳은 셋뿐이다: ① 범위 안 에이전트의 도구 환경 변수(secretEnvFor) ② 커넥터 전용 값의 그 커넥터 요청(heldSecretValue — 예: Jev 키)
//   ③ 없음. API 응답·로그·대화 기록·작업 과정에는 이름·범위·시각·끝 4자만 나간다. 꺼낸 값은 secret-values.mjs에 적어 글자 그대로 가린다.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { WS_ROOT, paths } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withDirLock } from './mutex.mjs';
import { rememberSecretValue, MIN_MASK } from './secret-values.mjs';
import { PROVIDER_AUTH_KEYS, EXPLICIT_SERVER_SECRET_KEYS, SERVER_ORIGIN_KEYS } from './runners/shared.mjs';
import { WIRE_ENV_KEYS } from './engine/native-flags.mjs';

export const AGENT_SECRETS_BASE = '.agent-secrets.json';
export const AGENT_SECRETS_KEY_BASE = '.agent-secrets.key';

/** 이름: 환경 변수 꼴 — 대문자로 시작, 대문자·숫자·밑줄, 2~64자(리드 결정). */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
/** 시스템·셸·러너가 기대는 이름 — 사용자 값이 덮으면 에이전트 명령이나 러너 자체가 엉뚱하게 돈다(에이미 RESERVED와 같은 목록 + 아르고 몫). */
const RESERVED = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP', 'PWD', 'OLDPWD', 'LANG', 'TERM', 'IFS', 'PS1', 'BASH_ENV', 'ENV', 'ZDOTDIR',
  'GIT_DIR', 'GIT_CONFIG', 'GIT_CONFIG_GLOBAL', 'GIT_SSH_COMMAND', 'SSH_AUTH_SOCK', 'NODE_OPTIONS', 'NODE_PATH', 'PYTHONPATH', 'PYTHONSTARTUP', 'PERL5OPT', 'RUBYOPT',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSH_ASKPASS', 'EDITOR', 'VISUAL', 'PAGER', 'BROWSER', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
  'OPENAI_BASE_URL', 'OPENROUTER_API_KEY', 'XAI_API_KEY', 'PYTHONHOME', 'PERL5LIB', 'RUBYLIB', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', /* 분리 검수 L2 — 러너 자격이 나가는 길·실행 경로를 바꾸는 이름 */ 'ENABLE_TOOL_SEARCH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'COMSPEC',
  ...PROVIDER_AUTH_KEYS, ...EXPLICIT_SERVER_SECRET_KEYS, ...SERVER_ORIGIN_KEYS, ...WIRE_ENV_KEYS,
]);
// 접두 — 아르고·러너·Next·동적 링커가 읽는 이름공간. CREWBASE_는 옛 이름(ARGO_ROOT 병행).
const RESERVED_PREFIX = /^(GIT_|ARGO_|CREWBASE_|ANTHROPIC_|CLAUDE_CODE_|CODEX_|GEMINI_|RESPONSES_|NEXT_|NEXT_PUBLIC_|__NEXT|ELECTRON_|DYLD_|LD_|MCP_|NODE_|NPM_CONFIG_|SUPABASE_SERVICE)/;
/** 커넥터 전용 값 — 에이전트 환경에 넣지 않고 그 커넥터 요청에만 붙인다(에이미 holdForConnectors, spec 18 11-8). */
export const HELD_FOR_CONNECTORS = Object.freeze(['TYPESAFE_API_KEY', 'TAILSCALE_API_KEY']); // Jev·Tailscale 토큰 — 커넥터 도구만 쓴다(에이전트 명령 환경에 넣지 않는다)
const HELD = new Set(HELD_FOR_CONNECTORS);
/** 값 길이 — 가림(secret-values.mjs MIN_MASK)보다 짧으면 받지 않는다: 짧은 값은 가리면 낱말이 가려지고, 안 가리면 샌다. */
export const SECRET_VALUE_MIN = MIN_MASK;
export const SECRET_VALUE_MAX = 16_384;
const REQUEST_CAP = 20;
const AUDIT_CAP = 50;
/** 마지막 사용 시각은 이 간격보다 오래됐을 때만 다시 쓴다(DB 위생 규칙 — 값이 같으면 쓰지 않는다, 신선도의 일부 간격). */
export const LAST_USED_WRITE_MS = 10 * 60_000;

export class SecretError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const say = (lang, ko, en) => (lang === 'en' ? en : ko);

/** 이름 판정(순수) — 통과하면 이름, 아니면 SecretError(code: bad_name | reserved). */
export function checkSecretName(name, lang = 'ko') {
  const n = String(name ?? '').trim();
  if (!SECRET_NAME_RE.test(n)) throw new SecretError('bad_name', say(lang, '이름은 영문 대문자로 시작하고 대문자·숫자·밑줄만 써요(2~64자, 예: STRIPE_API_KEY).', 'Use 2–64 capital letters, digits and underscores, starting with a letter (e.g. STRIPE_API_KEY).'));
  if (RESERVED.has(n) || RESERVED_PREFIX.test(n)) throw new SecretError('reserved', say(lang, `${n}은(는) 시스템이나 Argo·러너가 쓰는 이름이라 저장할 수 없어요.`, `${n} is used by the system, Argo or a runner and cannot be stored.`));
  return n;
}
export const isValidSecretName = (name) => { try { checkSecretName(name); return true; } catch { return false; } };

/** 값 판정(순수) — 한 줄, 6자 이상, 16KB 이하. 앞뒤 공백은 뗀다. */
export function checkSecretValue(v, lang = 'ko') {
  const value = String(v ?? '').trim();
  if (!value || /[\r\n\0]/.test(value)) throw new SecretError('bad_value', say(lang, '값은 비우지 않고 한 줄로 넣어 주세요.', 'Enter the value on one line, not empty.'));
  if (value.length < SECRET_VALUE_MIN) throw new SecretError('too_short', say(lang, `값이 너무 짧아요(${SECRET_VALUE_MIN}자 이상). 짧은 값은 기록에서 가릴 수 없어요.`, `The value is too short (at least ${SECRET_VALUE_MIN} characters); short values cannot be hidden in logs.`));
  if (value.length > SECRET_VALUE_MAX) throw new SecretError('too_long', say(lang, '값이 너무 길어요(16KB 이하).', 'The value is too long (16 KB at most).'));
  return value;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 범위 정리(순수) — {kind:'all'} | {kind:'some', agents:[slug]}. 'some'에 아무도 없으면 아무도 못 쓴다(fail-closed, 에이미는 all로 바꿨다 — 아르고는 막는 쪽). */
export function cleanSecretScope(v) {
  const s = v && typeof v === 'object' ? v : {};
  if (s.kind !== 'some') return { kind: 'all' };
  const agents = Array.isArray(s.agents) ? [...new Set(s.agents.map((x) => String(x ?? '').trim()).filter((x) => SLUG_RE.test(x)))].slice(0, 100) : [];
  return { kind: 'some', agents };
}

/** 범위 판정(순수) — 이 에이전트가 이 항목을 쓸 수 있나. slug 없음(에이전트가 아닌 호출)은 'all'만. */
export const inSecretScope = (item, slug) => !!item && (item.scope?.kind !== 'some' || (!!slug && (item.scope.agents ?? []).includes(slug)));

/** 턴 맥락이 비밀 값을 받는가(순수) — 허용 목록: 미러 맥락이 없는 주인 쪽 턴(웹 1:1·위임·쪽지·예약·작업)만 받는다.
    ctx = { guest, mirror, mirrorKind, source }. 손님(참 같은 값이면 모두), 미러 맥락이 있는 턴(팀 메신저·텔레그램·슬랙·회의실 — 다른 사람이 함께 보거나 클라우드에 남는다),
    source 'messenger'(옮긴 메신저 방의 이어 실행처럼 맥락 없이 도는 메신저 턴, 분리 검수 M2)는 받지 않는다. ctx가 객체가 아니면 받지 않는다(fail-closed). */
export const turnGetsSecrets = (ctx) => !!ctx && typeof ctx === 'object' && !ctx.guest && !ctx.mirror && (ctx.mirrorKind ?? null) === null && ctx.source !== 'messenger';

/** 주입 집합(순수) — 값이 저장돼 있고, 커넥터 전용이 아니고, 범위 안인 이름들. 이 함수가 주입의 단일 판정이다(속성 시험의 기준 모델과 대조). */
export function injectionNames(items, values, slug, ctx) {
  if (!turnGetsSecrets(ctx)) return [];
  return (items ?? []).filter((m) => m && SECRET_NAME_RE.test(m.name) && !HELD.has(m.name) && values?.[m.name] && inSecretScope(m, slug)).map((m) => m.name).sort();
}

/* ─── 암호화 ─── */
const keyFile = () => join(WS_ROOT, AGENT_SECRETS_KEY_BASE);
let keyCache = null; let keyCachePath = null;
async function loadKey() {
  const f = keyFile();
  if (keyCache && keyCachePath === f) return keyCache;
  let buf = await readFile(f).catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
  if (!buf) {
    await mkdir(dirname(f), { recursive: true });
    try { await writeFile(f, randomBytes(32), { mode: 0o600, flag: 'wx' }); } catch (e) { if (e?.code !== 'EEXIST') throw e; } // 두 프로세스가 동시에 만들면 먼저 만든 쪽을 쓴다
    buf = await readFile(f);
  }
  if (buf.length !== 32) throw new SecretError('key_corrupt', '비밀 값 열쇠 파일이 손상되었습니다');
  keyCache = buf; keyCachePath = f;
  return buf;
}
const aad = (wsId, name) => Buffer.from(`argo-agent-secret:${wsId}:${name}`);
async function seal(wsId, name, value) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', await loadKey(), iv);
  c.setAAD(aad(wsId, name));
  const ct = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}
async function open(wsId, name, sealed) {
  const [v, iv, tag, ct] = String(sealed ?? '').split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', await loadKey(), Buffer.from(iv, 'base64url'));
    d.setAAD(aad(wsId, name));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; } // 열쇠가 바뀌었거나 다른 칸에서 옮긴 암호문 — 값 없음으로 본다(stored:false)
}

/* ─── 저장소 ─── */
const storeFile = (wsId) => join(paths(wsId).root, AGENT_SECRETS_BASE);
async function load(wsId) {
  const s = await readJson(storeFile(wsId), {});
  return {
    items: Array.isArray(s.items) ? s.items.filter((m) => m && SECRET_NAME_RE.test(m.name)) : [],
    values: s.values && typeof s.values === 'object' ? s.values : {},
    requests: Array.isArray(s.requests) ? s.requests : [],
    audit: Array.isArray(s.audit) ? s.audit : [],
  };
}
/** 읽고-고치고-쓰기는 프로세스 사이 잠금 안에서(상주 서버·앱 사이드카가 같은 파일을 쓴다 — creds.mjs와 같은 자리). */
const mutate = (wsId, fn) => withDirLock(`${storeFile(wsId)}.lockd`, async () => {
  const s = await load(wsId);
  const out = await fn(s);
  await writeJsonAtomic(storeFile(wsId), s);
  return out;
});
const audit = (s, op, name) => { s.audit = [...s.audit, { at: new Date().toISOString(), op, name }].slice(-AUDIT_CAP); };

/** 화면용 목록 — 값은 싣지 않는다. stored = 값이 실제로 열린다. */
export async function listSecrets(wsId) {
  const s = await load(wsId);
  const out = [];
  for (const m of s.items) {
    const stored = typeof (await open(wsId, m.name, s.values[m.name])) === 'string';
    out.push({
      name: m.name, stored,
      scope: cleanSecretScope(m.scope),
      ...(m.tail ? { tail: m.tail } : {}),
      ...(m.lastUsedAt ? { lastUsedAt: m.lastUsedAt } : {}),
      ...(m.description ? { description: m.description } : {}),
      ...(m.createdAt ? { createdAt: m.createdAt } : {}),
      ...(HELD.has(m.name) ? { connectorOnly: true } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
export async function listSecretRequests(wsId) {
  return (await load(wsId)).requests.map((r) => ({ name: r.name, agent: r.agent, at: r.at, ...(r.why ? { why: r.why } : {}) }));
}
export async function hasSecret(wsId, name) {
  const s = await load(wsId);
  return typeof (await open(wsId, name, s.values[name])) === 'string';
}

/** 값 저장(새로·바꾸기). scope를 주지 않으면 있던 범위(없으면 모두). 같은 이름의 요청은 모두 지운다(채워졌다). */
export async function saveSecret(wsId, { name, value, description, scope, lang = 'ko' }) {
  const n = checkSecretName(name, lang);
  const v = checkSecretValue(value, lang);
  const sealed = await seal(wsId, n, v);
  const replaced = await mutate(wsId, (s) => {
    const now = new Date().toISOString();
    const cur = s.items.find((m) => m.name === n);
    const desc = description !== undefined ? String(description ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200) : cur?.description;
    const next = {
      name: n, ...(desc ? { description: desc } : {}),
      scope: scope !== undefined ? cleanSecretScope(scope) : cleanSecretScope(cur?.scope ?? { kind: 'all' }),
      createdAt: cur?.createdAt ?? now, updatedAt: now,
      ...(cur?.lastUsedAt ? { lastUsedAt: cur.lastUsedAt } : {}),
      ...(v.length >= 12 ? { tail: v.slice(-4) } : {}), // 끝 4자는 12자 이상일 때만, 저장 시점에 계산(리드 결정)
    };
    s.items = [...s.items.filter((m) => m.name !== n), next];
    s.values[n] = sealed;
    s.requests = s.requests.filter((r) => r.name !== n);
    audit(s, cur ? 'replace' : 'add', n);
    return !!cur;
  });
  rememberSecretValue(n, v); // 이 프로세스가 방금 받은 값 — 바로 가린다
  return { name: n, replaced };
}

/** 범위만 바꾸기. */
export async function setSecretScope(wsId, name, scope, lang = 'ko') {
  const n = checkSecretName(name, lang);
  return mutate(wsId, (s) => {
    const m = s.items.find((x) => x.name === n);
    if (!m) throw new SecretError('not_found', say(lang, '저장된 값을 찾지 못했어요.', 'Stored value not found.'));
    m.scope = cleanSecretScope(scope);
    m.updatedAt = new Date().toISOString();
    audit(s, 'scope', n);
    return { name: n, scope: m.scope };
  });
}

/** 한 에이전트를 범위에 더한다(요청 채우기 — 값이 이미 있을 때). 'all'이면 그대로. */
export async function grantSecret(wsId, name, slug, lang = 'ko') {
  const n = checkSecretName(name, lang);
  return mutate(wsId, (s) => {
    const m = s.items.find((x) => x.name === n);
    if (!m) throw new SecretError('not_found', say(lang, '저장된 값을 찾지 못했어요.', 'Stored value not found.'));
    const sc = cleanSecretScope(m.scope);
    if (sc.kind === 'some' && SLUG_RE.test(slug) && !sc.agents.includes(slug)) m.scope = { kind: 'some', agents: [...sc.agents, slug] };
    m.updatedAt = new Date().toISOString();
    s.requests = s.requests.filter((r) => !(r.name === n && r.agent === slug));
    audit(s, 'grant', n);
    return { name: n, scope: cleanSecretScope(m.scope) };
  });
}

/** 지우기 — 사용자의 자기 비밀 값이다(기억 데이터 아님). 값·메타를 지우고 감사 한 줄(값 없음)만 남긴다. */
export async function removeSecret(wsId, name, lang = 'ko') {
  const n = checkSecretName(name, lang);
  return mutate(wsId, (s) => {
    const had = s.items.some((m) => m.name === n) || Object.hasOwn(s.values, n);
    s.items = s.items.filter((m) => m.name !== n);
    delete s.values[n];
    if (had) audit(s, 'remove', n);
    return { name: n, removed: had };
  });
}

/** 에이전트 요청 기록(request_secret) — 이름+에이전트로 하나만, 최근 20개. 값은 받지 않는다. */
export async function addSecretRequest(wsId, { name, agent, why = '' }, lang = 'ko') {
  const n = checkSecretName(name, lang);
  const a = String(agent ?? '').trim();
  if (!SLUG_RE.test(a)) throw new SecretError('bad_agent', 'bad agent');
  const w = String(why ?? '').replace(/[\r\n\t\x00-\x1f]+/g, ' ').trim().slice(0, 200);
  return mutate(wsId, (s) => {
    const rest = s.requests.filter((r) => !(r.name === n && r.agent === a));
    s.requests = [...rest, { name: n, agent: a, at: new Date().toISOString(), ...(w ? { why: w } : {}) }].slice(-REQUEST_CAP);
    return { name: n, agent: a };
  });
}
export async function dismissSecretRequest(wsId, name, agent, lang = 'ko') {
  const n = checkSecretName(name, lang);
  return mutate(wsId, (s) => {
    const before = s.requests.length;
    s.requests = s.requests.filter((r) => !(r.name === n && (agent == null || r.agent === agent)));
    return { removed: before - s.requests.length };
  });
}

/** 이 에이전트·이 턴이 쓸 환경 변수 — { env, names }. 꺼낸 값은 가림 목록에 적는다. 쓰기 없음(마지막 사용 시각은 markSecretsUsed). */
export async function secretEnvFor(wsId, slug, ctx) {
  if (!turnGetsSecrets(ctx)) return { env: {}, names: [] };
  let s;
  try { s = await load(wsId); } catch { return { env: {}, names: [] }; } // 손상 — 비밀 값 없이 턴은 돈다(readJson이 .corrupt로 옮겨 다음엔 빈 상태)
  const env = {};
  for (const n of injectionNames(s.items, s.values, slug, ctx)) {
    const v = await open(wsId, n, s.values[n]);
    if (typeof v !== 'string') continue;
    env[n] = v;
    rememberSecretValue(n, v);
  }
  return { env, names: Object.keys(env).sort() };
}

/** 커넥터 전용 값(예: Jev 키) — 그 커넥터 요청에만 붙인다. 손님 판정은 호출부(callConnectorTool)가 먼저 한다. */
export async function heldSecretValue(wsId, name) {
  if (!HELD.has(name)) return null;
  const s = await load(wsId).catch(() => null);
  if (!s) return null;
  const v = await open(wsId, name, s.values[name]);
  if (typeof v === 'string') rememberSecretValue(name, v);
  return typeof v === 'string' ? v : null;
}

/** 마지막 사용 시각 — 도구를 실제로 쓴 턴에서만 부른다. 이미 LAST_USED_WRITE_MS 안에 적혀 있으면 쓰지 않는다(유휴 쓰기 0). */
export async function markSecretsUsed(wsId, names, now = Date.now()) {
  if (!names?.length) return false;
  const want = new Set(names);
  const stale = (m) => want.has(m.name) && (!m.lastUsedAt || now - Date.parse(m.lastUsedAt) >= LAST_USED_WRITE_MS);
  const s0 = await load(wsId).catch(() => null);
  if (!s0 || !s0.items.some(stale)) return false; // 잠금·쓰기 없이 끝낸다
  return mutate(wsId, (s) => {
    let changed = false;
    for (const m of s.items) if (stale(m)) { m.lastUsedAt = new Date(now).toISOString(); changed = true; }
    return changed;
  });
}

/** 외부 MCP 서버 정의에서 이 턴의 비밀 값 이름을 빈 값으로 덮는다(분리 검수 M3) — 값은 셸 도구(Bash)용이고, 회사 mcp.json의 제3자 서버가 러너 env를 물려받아도 받지 않게.
    stdio(command) 정의만 바꾼다(원격 url 서버는 프로세스가 없다). 순수. */
export function hideSecretsFromMcp(servers, names) {
  if (!servers || !names?.length) return servers;
  const blank = Object.fromEntries(names.map((n) => [n, '']));
  return Object.fromEntries(Object.entries(servers).map(([k, d]) => [k, d && typeof d === 'object' && d.command ? { ...d, env: { ...(d.env ?? {}), ...blank } } : d]));
}
