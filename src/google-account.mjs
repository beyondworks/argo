// 구글 계정 층 — 메일·캘린더 화면과 커넥터(gmail·google-calendar)가 같은 구글 계정을 한 번만 저장해 함께 쓴다(2026-12-09 팀장 결정).
// 요청 원문(2026-12-09)은 PR 본문과 test/mail-api.test.mjs 머리에 둔다.
//
// 계약:
//  - 저장: 회사 루트의 `.connector-secrets.json`(커넥터 토큰과 같은 파일·같은 잠금) `googleAccounts` 칸. 이 파일은 크루 파일 도구 차단(permission-gate)·
//    내보내기 제외·동기화 제외(기기 로컬)·0600이다 — 커넥터 토큰과 같은 보호를 그대로 받는다. 토큰은 응답·로그·오류 문구에 싣지 않는다(publicAccount·scrub).
//  - 계정 하나 = 구글 주소 하나(id = 주소의 해시 앞 16자, 점 없음 — 메일 id `<account>.<gid>`가 갈라지지 않게). 계정은 권한 묶음(grant) 여러 개를 가진다:
//      own       — 이 화면의 동의로 받은 토큰(범위 목록 포함). 같은 주소로 다시 동의하면 include_granted_scopes로 받은 새 토큰이 옛 것을 대신한다.
//      connector — 이미 연결한 커넥터 기록(servers.gmail·servers['google-calendar'])을 가리키는 참조. 토큰을 복사하지 않고 그 기록을 읽고, 갱신하면 그 기록에 쓴다
//                  (커넥터를 연결해 둔 사용자에게 다시 묻지 않는다). 커넥터가 다른 계정으로 다시 연결되면 refresh 토큰 지문(rt)이 달라져 그 참조는 쓰지 않는다
//                  (계정 섞임 방지 — 다음 목록 읽기에서 새 주소를 확인해 맞는 계정에 다시 붙인다).
//  - 기능마다 필요한 범위가 있다(SCOPE). 그 범위를 가진 살아 있는 묶음이 없으면 scope_needed(동의를 더 받아야 함), 있었는데 죽었으면 expired.
//  - 화면의 동의는 커넥터와 같은 방식이다: 1회용 loopback 콜백(127.0.0.1, 포트 0, state·PKCE, 시간 제한). 데스크톱 앱은 그 주소를 시스템 브라우저로 연다
//    (화면 몫 — app/c/[ws]/settings/connector-open.mjs openAuthUrl).
//  - 주기 호출 없음. 토큰 갱신은 실제 호출 때만(만료 1분 전부터), 같은 묶음의 동시 갱신은 하나로 합친다.
//  - 구글 주소는 상수다(시험만 _setGoogleAccountEndpoints로 가짜 서버). 사용자 입력은 경로 조각으로만 들어가고 encodeURIComponent를 거친다(SSRF 없음).
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { paths } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { serverEnv } from './server-baked-env.mjs';

export const GOOGLE_SECRETS_BASE = '.connector-secrets.json'; // connectors.mjs CONNECTOR_SECRETS_BASE와 같은 파일(시험이 같음을 잠근다)

const DEFAULT_EP = Object.freeze({
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
  gmail: 'https://gmail.googleapis.com/gmail/v1/users/me',
  gmailUpload: 'https://gmail.googleapis.com/upload/gmail/v1/users/me',
  calendar: 'https://www.googleapis.com/calendar/v3',
});
let EP = { ...DEFAULT_EP };
/** 시험 전용 — 가짜 구글 서버로 바꾼다. 인자 없이 부르면 원래 주소로. */
export function _setGoogleAccountEndpoints(o = null) { EP = { ...DEFAULT_EP, ...(o ?? {}) }; }
export const googleEndpoint = (k) => EP[k];

/** 기능별 범위 — 커넥터 카탈로그(market.mjs)와 같은 문자열이라 커넥터 토큰을 그대로 쓸 수 있다. */
export const SCOPE = Object.freeze({
  mail: 'https://www.googleapis.com/auth/gmail.modify',
  purge: 'https://mail.google.com/',                 // 영구 삭제 — 평소에는 요청하지 않고 휴지통 비우기를 처음 할 때만(그룹웨어 메일과 같다)
  calendar: 'https://www.googleapis.com/auth/calendar',
});
const ID_SCOPES = ['openid', 'email', 'profile'];
/** 이 묶음이 want 범위를 덮는가 — 전권(mail.google.com)은 gmail.modify를 덮는다. */
export function grantCovers(scopes = [], want) {
  const s = new Set(scopes);
  if (s.has(want)) return true;
  return want === SCOPE.mail && s.has(SCOPE.purge);
}

// 커넥터 → 계정 층 참조. 범위는 카탈로그 값.
const CONNECTOR_REFS = Object.freeze({
  gmail: { scopes: [SCOPE.mail], whoami: async (call) => (await call('GET', `${EP.gmail}/profile`)).emailAddress },
  'google-calendar': { scopes: [SCOPE.calendar], whoami: async (call) => (await call('GET', `${EP.calendar}/calendars/primary`)).id },
});

/* ─── 오류 — 화면 계약의 코드만(토큰·구글 원문 없음) ─── */
export class GoogleError extends Error {
  constructor(code, status, extra = {}) { super(code); this.code = code; this.status = status; Object.assign(this, extra); }
}
const gerr = (code, status, extra) => new GoogleError(code, status, extra);
/** 토큰·secret 모양을 가린다(구글 오류 본문이 요청 일부를 되울릴 수 있다). */
export function scrub(s) {
  return String(s ?? '')
    .replace(/ya29\.[\w.\-]+/g, '[token]').replace(/1\/\/[\w.\-]+/g, '[token]').replace(/GOCSPX-[\w\-]+/g, '[secret]')
    .replace(/Bearer\s+[\w.\-~+/]+=*/gi, 'Bearer [token]');
}

/* ─── OAuth 클라이언트 — 커넥터와 같은 Argo 구글 클라이언트(카탈로그의 client_id + 서버 전용 secret 이름) ─── */
let clientOverride = null;
/** 시험 전용 — { client_id, client_secret } | null(설정 없음) | undefined(원래대로) */
export function _setGoogleClient(c) { clientOverride = c === undefined ? null : { v: c }; }
export async function googleClient() {
  if (clientOverride) return clientOverride.v;
  const { CONNECTOR_CATALOG } = await import('./market.mjs'); // 동적 — market→connectors(MCP SDK) 사슬을 이 모듈 로드에 얹지 않는다
  const item = CONNECTOR_CATALOG.find((c) => c.id === 'gmail');
  const id = item?.oauth?.client_id;
  const secret = item?.oauth?.client_secret_env ? serverEnv(item.oauth.client_secret_env) : '';
  if (!id || !secret) return null; // market.connectorReady와 같은 판정 — 없으면 화면은 「설정 없음」
  return { client_id: id, client_secret: secret };
}

/* ─── 저장소 ─── */
const storeFile = (wsId) => join(paths(wsId).root, GOOGLE_SECRETS_BASE);
const lockStore = (wsId, fn) => withLock(`connector:${wsId}`, fn, { file: storeFile(wsId) }); // 커넥터 저장과 같은 잠금 — 같은 파일을 덮지 않게
const loadStore = async (wsId) => { const s = await readJson(storeFile(wsId), {}); s.servers ??= {}; s.googleAccounts ??= {}; s.googleDismissed ??= {}; return s; };
async function mutate(wsId, fn) {
  return lockStore(wsId, async () => {
    const s = await loadStore(wsId);
    const out = await fn(s);
    await writeJsonAtomic(storeFile(wsId), s);
    return out;
  });
}

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
export const accountIdOf = (address) => `g${sha(`addr:${String(address).trim().toLowerCase()}`).slice(0, 16)}`;
const rtPrint = (tokens) => (tokens?.refresh_token || tokens?.access_token ? sha(`rt:${tokens.refresh_token || tokens.access_token}`).slice(0, 16) : null);
export const ACCOUNT_ID_RE = /^g[0-9a-f]{16}$/;

/** 커넥터 기록이 지금 이 참조 묶음과 같은 권한인가 — 다르면(다시 연결) 쓰지 않는다(계정 섞임 방지). */
function liveRef(s, g) {
  const rec = s.servers?.[g.ref];
  if (!rec || rec.status !== 'connected' || !rec.tokens?.access_token) return null;
  return rtPrint(rec.tokens) === g.rt ? rec : null;
}

/** 묶음 상태 — 'ok' | 'dead'(토큰 없음·갱신 거절) */
function grantState(s, g) {
  if (g.kind === 'connector') return liveRef(s, g) ? 'ok' : 'dead';
  return g.tokens?.refresh_token || g.tokens?.access_token ? 'ok' : 'dead';
}
const grantScopes = (g) => (Array.isArray(g.scopes) ? g.scopes : []);

/** 계정의 기능별 상태 — 'ok' | 'expired'(범위는 있었는데 죽음) | 'scope_needed'(범위 자체가 없음) */
function featureState(s, acct, want) {
  const having = (acct.grants ?? []).filter((g) => grantCovers(grantScopes(g), want));
  if (!having.length) return 'scope_needed';
  return having.some((g) => grantState(s, g) === 'ok') ? 'ok' : 'expired';
}

/** 화면에 내보내는 계정 모양 — 토큰·지문·참조 이름 없음. */
export function publicAccount(s, acct) {
  const mail = featureState(s, acct, SCOPE.mail);
  return {
    id: acct.id, provider: 'google', address: acct.address, display_name: acct.name ?? '', hosted_domain: acct.hd ?? '',
    status: mail, // 메일 화면 계약: 'ok'만 쓸 수 있음(그 밖은 다시 연결 띠). 'expired'(권한 죽음)·'scope_needed'(메일 권한을 받은 적 없음)
    // 기능별 상태 — 'ok' | 'expired' | 'scope_needed'. 캘린더 목록이 calendar 상태로 계정을 고른다.
    features: { mail, purge: featureState(s, acct, SCOPE.purge), calendar: featureState(s, acct, SCOPE.calendar) },
  };
}

/* ─── HTTP ─── */
const TIMEOUT_MS = 30_000;
async function readBody(res) {
  const text = await res.text().catch(() => '');
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { _text: text.slice(0, 2000) }; }
}
/** 요청 제한 응답에서 기다릴 초 — Retry-After(초 또는 날짜) → 본문의 'Retry after <날짜>' → 없으면 null */
export function retryAfterSec(headerValue, body = '', now = Date.now()) {
  const v = String(headerValue ?? '').trim();
  if (v) {
    const n = Number(v);
    if (Number.isFinite(n)) return Math.max(0, Math.ceil(n));
    const at = Date.parse(v);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - now) / 1000));
  }
  const m = /Retry after ([0-9T:.\-+Z ]{10,40})/i.exec(String(body));
  const at = m ? Date.parse(m[1].trim()) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : null;
}
/** 구글 응답 판정 → GoogleError. 401은 호출부가 갱신 뒤 다시 본다. */
export function classifyGoogle(status, body, headers) {
  const raw = JSON.stringify(body ?? {});
  const e = body?.error && typeof body.error === 'object' ? body.error : {};
  const reasons = [...(e.errors ?? []).map((x) => x?.reason), ...(e.details ?? []).map((x) => x?.reason), e.status].filter(Boolean).map(String);
  const has = (...r) => reasons.some((x) => r.includes(x));
  if (status === 429 || (status === 403 && (has('rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED', 'RESOURCE_EXHAUSTED', 'quotaExceeded') || /rateLimitExceeded|userRateLimitExceeded|RESOURCE_EXHAUSTED/.test(raw)))) {
    return gerr('rate_limited', 429, { retryAfter: Math.max(1, retryAfterSec(headers?.get?.('retry-after'), raw) ?? 30) });
  }
  if (status === 401) return gerr('expired', 401);
  if (status === 403 && (has('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient (authentication )?scopes?|SCOPE_INSUFFICIENT/i.test(raw))) return gerr('scope_needed', 403);
  if (status === 403) return gerr('forbidden', 403);
  if (status === 404 || status === 410) return gerr('not_found', 404);
  if (status === 400 || status === 409 || status === 412 || status === 413) return gerr(status === 413 ? 'too_big' : 'input', status === 413 ? 413 : 400);
  return gerr('server', 502);
}

/* ─── 토큰 갱신 — 같은 묶음의 동시 갱신은 하나로 ─── */
const refreshing = new Map();
async function tokenPost(form) {
  let res;
  try {
    res = await fetch(EP.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch { throw gerr('server', 502); }
  const j = await readBody(res);
  return { ok: res.ok && !!j.access_token, status: res.status, j };
}

/** 묶음 하나의 접근 토큰 갱신 — invalid_grant면 묶음을 죽이고 expired. 결과 토큰을 저장한다(own: 계정 층, connector: 커넥터 기록). */
function refreshGrant(wsId, acctId, gkey, getGrant) {
  const key = `${wsId}:${acctId}:${gkey}`;
  let p = refreshing.get(key);
  if (p) return p;
  p = (async () => {
    const s = await loadStore(wsId);
    const acct = s.googleAccounts[acctId];
    const g = acct && getGrant(acct);
    if (!g) throw gerr('expired', 401);
    const rec = g.kind === 'connector' ? liveRef(s, g) : null;
    if (g.kind === 'connector' && !rec) throw gerr('expired', 401);
    const tokens = g.kind === 'connector' ? rec.tokens : g.tokens;
    const client = (g.kind === 'connector' && rec.client?.client_id ? { ...rec.client } : null) ?? await googleClient();
    if (!client?.client_id) throw gerr('not_configured', 503);
    if (!client.client_secret) { const def = await googleClient(); if (def?.client_secret && def.client_id === client.client_id) client.client_secret = def.client_secret; }
    if (!tokens?.refresh_token) { await killGrant(wsId, acctId, gkey); throw gerr('expired', 401); }
    const r = await tokenPost({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}) });
    if (!r.ok) {
      if (r.j.error === 'invalid_grant') { await killGrant(wsId, acctId, gkey); throw gerr('expired', 401); }
      if (r.j.error === 'invalid_client' || r.j.error === 'unauthorized_client') throw gerr('not_configured', 503);
      throw gerr('server', 502);
    }
    // 구글은 갱신 응답에 refresh_token을 보통 다시 주지 않는다 — 기존 값을 지켜야 다음 갱신이 된다.
    const next = { ...tokens, ...r.j, refresh_token: r.j.refresh_token ?? tokens.refresh_token, expires_at: Date.now() + (Number(r.j.expires_in) || 3600) * 1000 };
    await mutate(wsId, (st) => {
      const a = st.googleAccounts[acctId];
      const gg = a && getGrant(a);
      if (!gg) return;
      if (gg.kind === 'connector') {
        const cur = st.servers[gg.ref];
        if (cur && rtPrint(cur.tokens) === gg.rt) {
          st.servers[gg.ref] = { ...cur, tokens: next, status: 'connected', updatedAt: new Date().toISOString() };
          delete st.servers[gg.ref].error; delete st.servers[gg.ref].errorCode;
          gg.rt = rtPrint(next); // 갱신 응답에 새 refresh가 오면 지문도 따라간다(같은 권한)
        }
      } else {
        gg.tokens = next;
      }
      a.updatedAt = new Date().toISOString();
    });
    return next.access_token;
  })().finally(() => { if (refreshing.get(key) === p) refreshing.delete(key); });
  refreshing.set(key, p);
  return p;
}

/** 묶음을 죽인다 — own은 토큰을 지우고, connector는 커넥터 기록을 'reauth'로(커넥터가 스스로 강등할 때와 같은 모양). */
async function killGrant(wsId, acctId, gkey) {
  await mutate(wsId, (s) => {
    const a = s.googleAccounts[acctId];
    const g = a?.grants?.find((x) => grantKey(x) === gkey);
    if (!g) return;
    if (g.kind === 'connector') {
      const rec = s.servers[g.ref];
      if (rec && rtPrint(rec.tokens) === g.rt) {
        s.servers[g.ref] = { ...rec, status: 'reauth', errorCode: 'reauth_required', updatedAt: new Date().toISOString() };
        delete s.servers[g.ref].tokens; delete s.servers[g.ref].verifier;
      }
    } else {
      delete g.tokens;
    }
  });
}
const grantKey = (g) => (g.kind === 'connector' ? `c:${g.ref}` : `o:${g.at ?? 0}`);

/**
 * 이 계정으로 want 범위의 구글 API를 부르는 함수를 돌려준다 — call(method, url, { body, headers, raw, retry }) → JSON(raw면 { buf, headers }).
 * 401이면 한 번만 갱신·재시도하고, 그래도 401이면 그 묶음을 죽이고 expired. 범위가 없으면 scope_needed, 계정이 없으면 not_found.
 */
export async function googleCaller(wsId, acctId, want) {
  if (!ACCOUNT_ID_RE.test(String(acctId ?? ''))) throw gerr('not_found', 404);
  const s = await loadStore(wsId);
  const acct = s.googleAccounts[acctId];
  if (!acct) throw gerr('not_found', 404);
  const having = (acct.grants ?? []).filter((g) => grantCovers(grantScopes(g), want));
  if (!having.length) throw gerr('scope_needed', 403);
  // own 먼저(이 화면이 받은 권한), 그다음 커넥터 참조. 살아 있는 것만.
  const alive = [...having.filter((g) => g.kind !== 'connector'), ...having.filter((g) => g.kind === 'connector')].filter((g) => grantState(s, g) === 'ok');
  if (!alive.length) throw gerr('expired', 401);
  const g = alive[0];
  const gkey = grantKey(g);
  const getGrant = (a) => a.grants?.find((x) => grantKey(x) === gkey);
  const tokens = g.kind === 'connector' ? liveRef(s, g).tokens : g.tokens;
  let access = tokens.access_token && (!tokens.expires_at || tokens.expires_at - Date.now() > 60_000) ? tokens.access_token : null;
  let refreshed = false;
  const once = async (method, url, { body, headers = {} } = {}) => {
    try {
      return await fetch(url, {
        method, headers: { authorization: `Bearer ${access}`, ...(body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body !== undefined ? { body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch { throw gerr('server', 502); }
  };
  return async function call(method, url, opts = {}) {
    if (!access) { access = await refreshGrant(wsId, acctId, gkey, getGrant); refreshed = true; }
    let res = await once(method, url, opts);
    if (res.status === 401 && !refreshed) {
      await res.body?.cancel().catch(() => {});
      access = await refreshGrant(wsId, acctId, gkey, getGrant);
      refreshed = true;
      res = await once(method, url, opts);
    }
    if (res.status === 401) { await res.body?.cancel().catch(() => {}); await killGrant(wsId, acctId, gkey); throw gerr('expired', 401); }
    if (opts.raw && res.ok) return { buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
    if (res.status === 204) return {};
    const j = await readBody(res);
    if (!res.ok) throw classifyGoogle(res.status, j, res.headers);
    return j;
  };
}

/* ─── 커넥터 토큰 가져오기(다시 묻지 않기) ─── */
const importTried = new Map(); // `${ws}:${ref}:${rt}` → 시각 — 실패하면 10분 뒤에 다시(목록 읽을 때마다 구글을 부르지 않게)
const IMPORT_RETRY_MS = 10 * 60_000;

/** 커넥터 기록을 계정 층에 붙인다. 이미 같은 지문의 참조가 있거나, 사용자가 메일 화면에서 끊은 것(dismissed)이면 건너뛴다. 주소 확인에 구글 1회. */
async function importConnectors(wsId) {
  const s = await loadStore(wsId);
  let changed = false;
  for (const [ref, spec] of Object.entries(CONNECTOR_REFS)) {
    const rec = s.servers[ref];
    if (!rec || rec.status !== 'connected' || !rec.tokens?.access_token) continue;
    const rt = rtPrint(rec.tokens);
    if (Object.values(s.googleAccounts).some((a) => a.grants?.some((g) => g.kind === 'connector' && g.ref === ref && g.rt === rt))) continue;
    if (s.googleDismissed[ref] === rt) continue;
    const tk = `${wsId}:${ref}:${rt}`;
    if (Date.now() - (importTried.get(tk) ?? 0) < IMPORT_RETRY_MS) continue;
    importTried.set(tk, Date.now());
    let address;
    try {
      // 임시 계정 없이 그 기록의 토큰으로 주소만 확인한다(401이면 한 번 갱신 — 갱신 토큰은 커넥터 기록에 저장).
      const call = await refCaller(wsId, ref, rec);
      address = String(await spec.whoami(call) ?? '').trim().toLowerCase();
    } catch { continue; }
    if (!/^[^\s@]+@[^\s@]+$/.test(address)) continue;
    await mutate(wsId, (st) => {
      const cur = st.servers[ref];
      // 확인하는 사이 커넥터가 다른 권한으로 다시 연결됐으면 붙이지 않는다(주소를 확인한 권한과 같은 refresh 토큰일 때만)
      if (!cur?.tokens || (cur.tokens.refresh_token ?? null) !== (rec.tokens.refresh_token ?? null)) return;
      const nowRt = rtPrint(cur.tokens);
      // 이 커넥터를 가리키던 옛 참조(다른 계정일 수 있다)는 떼어 낸다 — 한 커넥터 기록은 한 계정에만 붙는다
      for (const a of Object.values(st.googleAccounts)) a.grants = (a.grants ?? []).filter((g) => !(g.kind === 'connector' && g.ref === ref));
      const id = accountIdOf(address);
      const a = st.googleAccounts[id] ?? (st.googleAccounts[id] = { id, address, name: '', hd: '', grants: [], createdAt: new Date().toISOString() });
      a.grants.push({ kind: 'connector', ref, rt: nowRt, scopes: [...spec.scopes], at: Date.now() });
      a.updatedAt = new Date().toISOString();
      delete st.googleDismissed[ref];
    });
    changed = true;
  }
  return changed;
}
/** 커넥터 기록 토큰으로 부르는 함수(가져오기 전 주소 확인용) — 401이면 한 번 갱신해 커넥터 기록에 저장 */
async function refCaller(wsId, ref, rec) {
  let access = rec.tokens.access_token;
  const doFetch = async (method, url) => {
    try { return await fetch(url, { method, headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch { throw gerr('server', 502); }
  };
  return async (method, url) => {
    let res = await doFetch(method, url);
    if (res.status === 401 && rec.tokens.refresh_token) {
      await res.body?.cancel().catch(() => {});
      const client = rec.client?.client_id ? { ...rec.client } : await googleClient();
      if (!client?.client_id) throw gerr('not_configured', 503);
      if (!client.client_secret) { const def = await googleClient(); if (def?.client_secret) client.client_secret = def.client_secret; }
      const r = await tokenPost({ grant_type: 'refresh_token', refresh_token: rec.tokens.refresh_token, client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}) });
      if (!r.ok) throw gerr('expired', 401);
      const next = { ...rec.tokens, ...r.j, refresh_token: r.j.refresh_token ?? rec.tokens.refresh_token, expires_at: Date.now() + (Number(r.j.expires_in) || 3600) * 1000 };
      await mutate(wsId, (st) => { const cur = st.servers[ref]; if (cur && rtPrint(cur.tokens) === rtPrint(rec.tokens)) st.servers[ref] = { ...cur, tokens: next, updatedAt: new Date().toISOString() }; });
      access = next.access_token;
      res = await doFetch(method, url);
    }
    const j = await readBody(res);
    if (!res.ok) throw classifyGoogle(res.status, j, res.headers);
    return j;
  };
}

/** 커넥터 기록이 사라졌거나 다른 권한으로 바뀐 참조를 정리하고, 묶음이 하나도 없는 계정을 지운다(바뀐 게 있을 때만 쓴다). */
async function pruneRefs(wsId) {
  const s = await loadStore(wsId);
  const stale = (g) => g.kind === 'connector' && (!s.servers[g.ref] || (s.servers[g.ref].tokens && rtPrint(s.servers[g.ref].tokens) !== g.rt));
  const dirty = Object.values(s.googleAccounts).some((a) => (a.grants ?? []).some(stale) || !(a.grants ?? []).length);
  if (!dirty) return;
  await mutate(wsId, (st) => {
    const isStale = (g) => g.kind === 'connector' && (!st.servers[g.ref] || (st.servers[g.ref].tokens && rtPrint(st.servers[g.ref].tokens) !== g.rt));
    for (const [id, a] of Object.entries(st.googleAccounts)) {
      a.grants = (a.grants ?? []).filter((g) => !isStale(g));
      if (!a.grants.length) delete st.googleAccounts[id];
    }
  });
}

/** 회사의 구글 계정 목록(공개 모양). 커넥터 토큰을 먼저 붙이고(처음 한 번), 끊긴 참조를 정리한다. */
export async function listGoogleAccounts(wsId, { importRefs = true } = {}) {
  if (importRefs) { await pruneRefs(wsId); await importConnectors(wsId).catch(() => false); }
  const s = await loadStore(wsId);
  return Object.values(s.googleAccounts)
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.address.localeCompare(b.address))
    .map((a) => publicAccount(s, a));
}
/** 내부용 — 계정 원본(토큰 포함)을 밖으로 내지 않고 주소만 */
export async function accountAddress(wsId, acctId) {
  const s = await loadStore(wsId);
  return s.googleAccounts[acctId]?.address ?? null;
}

/* ─── 동의 시작 — 1회용 loopback 콜백(커넥터 startConnect와 같은 방식) ─── */
const CONNECT_TIMEOUT_MS = 5 * 60_000;
const PENDING_MAX = 3; // 회사당 동시에 열어 두는 콜백 창구 — 넘으면 가장 오래된 것을 닫는다
const pending = new Map(); // wsId → [{ close }]
const DONE = (ok) => `<!doctype html><meta charset="utf-8"><title>Argo</title><body style="font-family:sans-serif;padding:2rem">${ok
  ? '연결되었습니다 — 이 창을 닫고 Argo로 돌아가 주세요. / Connected — close this tab and return to Argo.'
  : '연결하지 못했습니다 — Argo에서 다시 시도해 주세요. / Could not connect — try again in Argo.'}</body>`;

/**
 * 동의 주소를 만든다. scopes = 기능 범위(SCOPE 값들). hint = 계정 주소(다시 연결). 반환 { url, done }(done은 시험·관측용, 라우트는 기다리지 않는다).
 * 동의가 끝나면 콜백이 코드 교환 → 사용자 정보(주소) → 계정 저장까지 한다.
 */
export async function startGoogleConnect(wsId, { scopes = [], hint = null, timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  paths(wsId); // 회사 id 검사
  const client = await googleClient();
  if (!client) throw gerr('not_configured', 503);
  const want = [...new Set(scopes.filter((x) => Object.values(SCOPE).includes(x)))];
  if (!want.length) throw gerr('input', 400);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  let settle;
  const arrived = new Promise((r) => { settle = r; });
  const entry = { settled: false, close: () => {} };
  const cb = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
    // state 불일치 = 위조·혼선 — 거절하되 진행 중 시도는 죽이지 않는다(커넥터와 같은 이유). 쿼리를 되비추지 않는다.
    if (u.searchParams.get('state') !== state) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('state mismatch'); return; }
    if (entry.settled) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE(true)); return; } // 새로 고침 등 두 번째 요청 — 걸어 두지 않는다
    entry.settled = true;
    const code = u.searchParams.get('code');
    settle({ code, error: u.searchParams.get('error') ? 'denied' : (code ? null : 'no_code'), res });
  });
  await new Promise((resolve, reject) => { cb.on('error', reject); cb.listen(0, '127.0.0.1', resolve); });
  const bound = cb.address();
  if (bound?.address !== '127.0.0.1') { cb.close(); throw gerr('server', 500); } // loopback 밖에 열리면 중단(fail-closed)
  const redirectUri = `http://127.0.0.1:${bound.port}/callback`;
  const list = pending.get(wsId) ?? [];
  entry.close = () => cb.close();
  list.push(entry);
  while (list.length > PENDING_MAX) list.shift().close();
  pending.set(wsId, list);
  const q = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code',
    scope: [...ID_SCOPES, ...want].join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', // consent: 다시 연결해도 refresh 토큰을 받는다
    state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  if (typeof hint === 'string' && /^[^\s@]{1,200}@[^\s@]{1,200}$/.test(hint.trim())) q.set('login_hint', hint.trim());
  const done = (async () => {
    const timer = setTimeout(() => settle({ error: 'timeout' }), timeoutMs);
    timer.unref?.();
    const out = await arrived;
    clearTimeout(timer);
    let result;
    try {
      if (out.error) throw gerr(out.error, 400);
      result = await finishGoogleConnect(wsId, { code: out.code, redirectUri, verifier, client });
      out.res?.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE(true));
    } catch (e) {
      out.res?.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(DONE(false));
      result = { ok: false, error: e?.code ?? 'server' };
    } finally {
      cb.close();
      const l = pending.get(wsId) ?? [];
      const i = l.indexOf(entry); if (i >= 0) l.splice(i, 1);
      if (!l.length) pending.delete(wsId);
    }
    return result;
  })();
  return { url: `${EP.auth}?${q}`, done, redirectUri };
}

/** 코드 교환 → 주소 확인 → 계정 저장. 받은 범위(scope)를 묶음에 남긴다. */
async function finishGoogleConnect(wsId, { code, redirectUri, verifier, client }) {
  const r = await tokenPost({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, client_id: client.client_id, client_secret: client.client_secret });
  if (!r.ok) throw gerr('exchange', 400);
  const tok = r.j;
  let who;
  try {
    const res = await fetch(EP.userinfo, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    who = await readBody(res);
    if (!res.ok) throw new Error('userinfo');
  } catch { throw gerr('no_email', 400); }
  const address = String(who.email ?? '').trim().toLowerCase();
  if (!address || who.email_verified === false || !/^[^\s@]+@[^\s@]+$/.test(address)) throw gerr('no_email', 400);
  const granted = String(tok.scope ?? '').split(/\s+/).filter((x) => Object.values(SCOPE).includes(x));
  const id = accountIdOf(address);
  await mutate(wsId, (s) => {
    const a = s.googleAccounts[id] ?? (s.googleAccounts[id] = { id, address, grants: [], createdAt: new Date().toISOString() });
    a.name = String(who.name ?? a.name ?? '').slice(0, 200);
    a.hd = String(who.hd ?? a.hd ?? '').slice(0, 200);
    const fresh = { kind: 'own', scopes: granted, tokens: { access_token: tok.access_token, refresh_token: tok.refresh_token ?? null, expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000 }, at: Date.now() };
    if (!fresh.tokens.refresh_token) {
      // refresh 없이 온 응답(드묾) — 같은 범위의 옛 refresh를 이어 쓴다
      const old = (a.grants ?? []).find((g) => g.kind === 'own' && g.tokens?.refresh_token && granted.every((x) => grantCovers(g.scopes, x)));
      if (old) fresh.tokens.refresh_token = old.tokens.refresh_token;
    }
    // 새 묶음이 덮는 옛 own 묶음은 뺀다(include_granted_scopes — 새 토큰이 옛 범위를 이어받는다). 커넥터 참조는 그대로 둔다.
    a.grants = [...(a.grants ?? []).filter((g) => g.kind === 'connector' || !grantScopes(g).every((x) => grantCovers(granted, x))), fresh];
    a.updatedAt = new Date().toISOString();
  });
  return { ok: true, account: id };
}

/**
 * 계정 끊기 — 이 화면의 계정 층에서 지운다. own 토큰은 구글에서 철회한다(실패해도 끊는다).
 * 단 같은 구글 계정을 커넥터가 쓰고 있으면 철회하지 않는다: 같은 클라이언트의 철회는 그 사용자의 모든 토큰을 끊어 커넥터(에이전트 연결)까지 죽인다.
 * 그 커넥터는 다시 가져오지 않게 지문을 dismissed에 남긴다(커넥터를 다시 연결하면 지문이 바뀌어 다시 붙는다). 반환 { ok, revoked }.
 */
export async function disconnectGoogleAccount(wsId, acctId) {
  if (!ACCOUNT_ID_RE.test(String(acctId ?? ''))) return { ok: true, revoked: false };
  const removed = await mutate(wsId, (s) => {
    const a = s.googleAccounts[acctId];
    if (!a) return null;
    delete s.googleAccounts[acctId];
    const refs = (a.grants ?? []).filter((g) => g.kind === 'connector');
    for (const g of refs) s.googleDismissed[g.ref] = g.rt;
    // 붙어 있지 않아도(끊은 뒤 다시 연결 등) 이 회사에 구글 커넥터 기록이 살아 있으면 같은 사용자일 수 있다 — 철회하면 그 연결까지 끊긴다(분리 검수 중간 4)
    const liveConnectorSameUser = refs.some((g) => s.servers[g.ref]?.tokens) || Object.keys(CONNECTOR_REFS).some((ref) => s.servers[ref]?.tokens);
    return { address: a.address, tokens: (a.grants ?? []).filter((g) => g.kind !== 'connector').map((g) => g.tokens?.refresh_token || g.tokens?.access_token).filter(Boolean), keep: liveConnectorSameUser };
  });
  if (!removed) return { ok: true, revoked: false };
  if (!removed.keep && await sameAddressElsewhere(wsId, removed.address)) removed.keep = true; // 다른 회사가 같은 구글 계정을 쓰면 철회하지 않는다
  if (removed.keep || !removed.tokens.length) return { ok: true, revoked: false };
  let revoked = false;
  for (const t of removed.tokens) {
    try {
      const res = await fetch(EP.revoke, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      revoked = revoked || res.ok;
    } catch { /* 철회 실패여도 이 기기에서는 끊는다 */ }
  }
  return { ok: true, revoked };
}

/** 다른 회사 금고에 같은 주소 계정이 있는가(철회 전 확인 — 같은 클라이언트의 철회는 그 사용자의 모든 연결을 끊는다) */
async function sameAddressElsewhere(wsId, address) {
  const { readdir } = await import('node:fs/promises');
  const { WS_ROOT, WS_ID_RE } = await import('./workspace.mjs');
  const ids = await readdir(WS_ROOT).catch(() => []);
  for (const id of ids) {
    if (id === wsId || !WS_ID_RE.test(id)) continue;
    const s = await readJson(join(WS_ROOT, id, GOOGLE_SECRETS_BASE), {}).catch(() => ({}));
    if (Object.values(s.googleAccounts ?? {}).some((a) => a?.address === address)) return true;
    if (Object.keys(CONNECTOR_REFS).some((ref) => s.servers?.[ref]?.tokens)) return true; // 주소를 모르는 커넥터 기록 — 같은 사용자일 수 있다
  }
  return false;
}

/** 시험·정리용 — 열린 콜백 창구를 모두 닫는다 */
export function closeGoogleConnects() {
  for (const l of pending.values()) for (const e of l) e.close();
  pending.clear();
  importTried.clear();
}
