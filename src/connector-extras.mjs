// 원격 MCP(OAuth)가 아닌 커넥터 — Jev(API 키)·에이지트(이 PC의 AIGIT 서버)·사용자가 더한 원격 MCP 서버(유건 2026-12-09 「커넥터에 현재 Aimee에 있는 목록 전부」·「커넥터에 '에이지트' 추가해줘」).
// 원격 MCP OAuth 카탈로그(market.mjs CONNECTOR_CATALOG)와 같은 화면 줄 모양({ id, name, note, status, hasTokens, notReady?, error? } + kind)을 만든다.
//
// Jev — 에이미 src/main/connectors/jev.ts(origin/main 4a3811da)를 옮겼다: 주소 api.typesafe.ai/v1/systemone, 키 이름 TYPESAFE_API_KEY, 20초, 질문 1~10개, state 20,000자.
//   키는 설정 › 비밀 값 저장소(agent-secrets.mjs)에 커넥터 전용(HELD_FOR_CONNECTORS)으로 두고, 에이전트 환경에는 넣지 않는다 — 이 파일이 요청 머리(Authorization)에만 붙인다.
//   state는 보내기 전에 저장된 비밀 값을 가린다(에이미 sends 문구 「저장된 비밀 값은 보내기 전에 가려요」).
// 에이지트 — AIGIT 서버(127.0.0.1:48610, AGENTTALK_PORT)의 /api/hello가 답할 때만 연결할 수 있다. 연결 = 회사 mcp.json에 aigit 플러그인의 stdio MCP(mcp.mjs)를
//   등록하는 것(에이지트 플러그인이 Claude Code에 하는 것과 같은 방식, ~/.claude/plugins/marketplaces/aigit/.mcp.json). 호스팅 모드에서는 임의 명령 MCP 금지라 쓸 수 없다.
// 사용자 원격 MCP — https 주소(또는 이 컴퓨터의 http loopback)만. 사설망·링크 로컬·메타데이터 주소는 IP·DNS 둘 다 거른다(SSRF).
import { existsSync } from 'node:fs';
import { isAbsolute, join, posix, win32 } from 'node:path';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { lookup as dnsLookup } from 'node:dns/promises';
import { maskSecretValuesDeep, maskSecretValues } from './secret-values.mjs';

const say = (lang, ko, en) => (lang === 'en' ? en : ko);

/* ─── Jev ─── */
export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
export const JEV_KEY_NAME = 'TYPESAFE_API_KEY';
const JEV_TIMEOUT_MS = 20_000;
const JEV_MAX_QUESTIONS = 10;
const JEV_MAX_INSTRUCTIONS = 2_000;
const JEV_MAX_STATE = 20_000;
const QKEY = /^[a-z][a-z0-9_]{0,39}$/;

export const JEV_TOOL = Object.freeze({
  name: 'jev_judge',
  description: 'Ask Jev (TypeSafe) how likely a situation meets each condition. questions: {key: {instructions}} (1–10, keys lowercase), state: a JSON object describing the situation (≤20,000 chars). Returns a probability 0..1 per key. The questions and state are sent to api.typesafe.ai.',
  inputSchema: { type: 'object', properties: { questions: { type: 'object' }, state: { type: 'object' } }, required: ['questions'] },
  annotations: { readOnlyHint: true, openWorldHint: true },
});

/** 에이전트 입력 검사(순수) — 에이미 cleanJevInput과 같은 규칙. 틀리면 사람 문구로 던진다. */
export function cleanJevInput(questions, state, lang = 'ko') {
  if (!questions || typeof questions !== 'object' || Array.isArray(questions)) throw new Error(say(lang, 'questions는 {키: {instructions}} 형태의 객체여야 해요.', 'questions must be an object {key: {instructions}}.'));
  const entries = Object.entries(questions);
  if (!entries.length || entries.length > JEV_MAX_QUESTIONS) throw new Error(say(lang, `질문은 1~${JEV_MAX_QUESTIONS}개로 보내 주세요.`, `Send 1 to ${JEV_MAX_QUESTIONS} questions.`));
  const out = {};
  for (const [k, v] of entries) {
    if (!QKEY.test(k)) throw new Error(say(lang, `질문 키 "${k.slice(0, 40)}"는 영문 소문자로 시작하고 소문자·숫자·밑줄만 써요.`, `Question key "${k.slice(0, 40)}": start with a lowercase letter; lowercase letters, digits and underscores only.`));
    const text = typeof v === 'string' ? v : v?.instructions;
    if (typeof text !== 'string' || !text.trim()) throw new Error(say(lang, `질문 "${k}"에 instructions(판정할 내용)를 넣어 주세요.`, `Give question "${k}" its instructions.`));
    out[k] = { type: 'noul', instructions: text.trim().slice(0, JEV_MAX_INSTRUCTIONS) };
  }
  const s = state ?? {};
  if (typeof s !== 'object' || Array.isArray(s)) throw new Error(say(lang, 'state는 객체여야 해요.', 'state must be an object.'));
  if (JSON.stringify(s).length > JEV_MAX_STATE) throw new Error(say(lang, `state가 너무 커요(${JEV_MAX_STATE}자까지). 판정에 필요한 부분만 보내 주세요.`, `state is too large (up to ${JEV_MAX_STATE} characters). Send only what the judgement needs.`));
  return { questions: out, state: s };
}

export class JevError extends Error { constructor(kind, status) { super(`jev_${kind}${status ? `_${status}` : ''}`); this.kind = kind; this.status = status; } }
export function jevMessage(kind, lang = 'ko', status) {
  switch (kind) {
    case 'key': return say(lang, 'Jev가 키를 받지 않았어요. 설정 › 커넥터에서 Jev를 다시 연결해 주세요.', 'Jev refused the key. Connect Jev again in Settings › Connectors.');
    case 'limit': return say(lang, 'Jev 호출 한도에 걸렸어요. 잠시 뒤에 다시 하거나 판정 없이 진행하세요.', 'Jev rate limit reached. Try again later or go on without the judgement.');
    case 'timeout': return say(lang, 'Jev 응답이 20초 안에 오지 않았어요. 한 번 더 시도하거나 판정 없이 진행하세요.', 'Jev did not answer within 20 seconds. Try once more or go on without the judgement.');
    case 'network': return say(lang, 'Jev에 연결하지 못했어요(네트워크). 연결을 확인한 뒤 다시 하세요.', 'Could not reach Jev (network). Check the connection and try again.');
    case 'server': return say(lang, `Jev 서버 오류예요${status ? `(${status})` : ''}. 잠시 뒤에 다시 하세요.`, `Jev server error${status ? ` (${status})` : ''}. Try again later.`);
    default: return say(lang, 'Jev 응답 형식이 예상과 달랐어요. 판정 없이 진행하세요.', 'Jev answered in an unexpected format. Go on without the judgement.');
  }
}

/** 판정 호출 한 번 — 키는 이 요청의 Authorization 머리에만. 반환: 질문별 확률(0..1). fetchImpl은 시험 이음매. */
export async function callJev(key, input, { fetchImpl = fetch, signal = null } = {}) {
  const timeout = AbortSignal.timeout(JEV_TIMEOUT_MS);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetchImpl(JEV_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'Argo' }, // 에지가 실제 User-Agent 없는 요청을 막는다(에이미 실측 403 1010)
      body: JSON.stringify({ model: 'jev-latest', questions: input.questions, state: input.state }),
      signal: sig,
    });
  } catch { throw new JevError(timeout.aborted ? 'timeout' : 'network'); }
  if (res.status === 401 || res.status === 403) throw new JevError('key', res.status);
  if (res.status === 429) throw new JevError('limit', 429);
  if (!res.ok) throw new JevError('server', res.status);
  let body;
  try { body = await res.json(); } catch { throw new JevError('format'); }
  const out = {};
  for (const k of Object.keys(input.questions)) {
    const p = body?.answers?.[k]?.noul;
    if (typeof p !== 'number' || !Number.isFinite(p)) throw new JevError('format');
    out[k] = Math.min(1, Math.max(0, p));
  }
  return out;
}
/** 연결 확인 — 답이 숫자이기만 하면 된다(에이미 JEV_CHECK). */
export const JEV_CHECK = Object.freeze({
  questions: { argo_connection_check: { type: 'noul', instructions: 'Is the state an empty connection check from the Argo app?' } },
  state: { purpose: 'connection check' },
});

/** 에이전트의 jev_judge 호출 — 결과는 callConnectorTool과 같은 { ok, isError, content } 모양. 손님·상태 판정은 호출부가 먼저 한다. */
export async function runJevTool(wsId, args, { lang = 'ko', fetchImpl = fetch } = {}) {
  const { heldSecretValue } = await import('./agent-secrets.mjs');
  const key = await heldSecretValue(wsId, JEV_KEY_NAME);
  const fail = (code, text) => ({ ok: false, isError: true, error: code, content: [{ type: 'text', text }] });
  if (!key) return fail('not_connected', say(lang, "커넥터 'jev'가 연결되어 있지 않습니다 — 설정에서 연결해 주세요", "Connector 'jev' is not connected — connect it in Settings"));
  let input;
  try { input = cleanJevInput(args?.questions, args?.state, lang); } catch (e) { return { ok: false, isError: true, content: [{ type: 'text', text: e.message }] }; }
  // 보내기 전에 저장된 비밀 값을 가린다 — 에이전트가 state에 값을 실어도 회사 밖으로 나가지 않게.
  const safe = { questions: maskSecretValuesDeep(input.questions), state: maskSecretValuesDeep(input.state) };
  try {
    const answers = await callJev(key, safe, { fetchImpl });
    return { ok: true, isError: false, content: [{ type: 'text', text: JSON.stringify(answers) }] };
  } catch (e) {
    return fail('call_failed', jevMessage(e?.kind, lang, e?.status));
  }
}

/* ─── 에이지트(AIGIT) ─── */
export const AIGIT_ID = 'aigit';
export const aigitPort = () => { const n = Number(process.env.AGENTTALK_PORT || 48610); return Number.isInteger(n) && n > 0 && n < 65536 ? n : 48610; };
/** 이 PC의 AIGIT 서버가 답하나 — { ok, dir?, version?, why? }. 고정 loopback 포트만 본다(사용자 입력 주소 없음). */
/** 에이지트 설치 자리(순수) — 앱 자리(~/Tools/agenttalk)와 Claude Code 플러그인 자리(~/.claude/plugins/marketplaces/aigit, ~/.claude/plugins/cache/aigit/aigit/<판>). '..'은 받지 않는다. */
export function aigitDirAllowed(dir, home = homedir()) {
  const d = String(dir ?? '').replace(/\\/g, '/').replace(/\/+$/, ''); // 윈도우 경로는 / 로 맞춰 비교한다
  if (!(posix.isAbsolute(String(dir ?? '')) || win32.isAbsolute(String(dir ?? ''))) || d.split('/').includes('..')) return false;
  const h = String(home).replace(/\\/g, '/').replace(/\/+$/, '');
  return d === `${h}/Tools/agenttalk` || d === `${h}/.claude/plugins/marketplaces/aigit` || new RegExp(`^${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.claude/plugins/cache/aigit/aigit/[A-Za-z0-9._-]+$`).test(d);
}
export async function aigitProbe({ fetchImpl = fetch, port = aigitPort(), exists = existsSync, home = homedir() } = {}) {
  let h;
  try {
    const r = await fetchImpl(`http://127.0.0.1:${port}/api/hello`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return { ok: false, why: 'no_server' };
    h = await r.json();
  } catch { return { ok: false, why: 'no_server' }; }
  if (h?.app !== 'agenttalk') return { ok: false, why: 'not_aigit' };
  const dir = typeof h.dir === 'string' ? h.dir : '';
  if (!dir || !isAbsolute(dir) || !exists(join(dir, 'mcp.mjs'))) return { ok: false, why: 'no_mcp' };
  // 답한 서버가 알려 준 자리를 그대로 믿지 않는다(분리 검수 M4: 포트를 먼저 잡은 아무 프로세스가 자기 폴더를 알려 주면 그 mcp.mjs가 모든 에이전트 턴에서 실행된다).
  // 에이지트가 설치되는 자리(앱 자리 ~/Tools/agenttalk, Claude Code 플러그인 자리)만 받는다.
  if (!aigitDirAllowed(dir, home)) return { ok: false, why: 'untrusted_dir' };
  return { ok: true, dir, ...(typeof h.version === 'string' ? { version: h.version.slice(0, 20) } : {}) };
}
/** mcp.json에 넣을 정의(순수) — 아르고의 노드로 에이지트 MCP를 띄운다. AIGIT_CLIENT는 방 화면의 도구 이름. */
export const aigitMcpDef = (dir, node = process.execPath) => ({ command: node, args: [join(dir, 'mcp.mjs')], env: { AIGIT_CLIENT: 'argo' } });

/* ─── 사용자 원격 MCP 서버 ─── */
const V4_BLOCK = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4num = (ip) => ip.split('.').reduce((n, o) => (n * 256) + Number(o), 0);
const inV4 = (ip, [base, bits]) => { const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0; return ((v4num(ip) & mask) >>> 0) === ((v4num(base) & mask) >>> 0); };
/** 주소 분류(순수) — 'loopback' | 'private'(사설·링크 로컬·예약·다중 송신·문서용) | 'public'. */
export function classifyIp(ip) {
  const s = String(ip ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  const fam = isIP(s);
  if (fam === 4) {
    if (inV4(s, ['127.0.0.0', 8])) return 'loopback';
    return V4_BLOCK.some((r) => inV4(s, r)) ? 'private' : 'public';
  }
  if (fam === 6) {
    if (s === '::1') return 'loopback';
    if (s === '::') return 'private';
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return classifyIp(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) { // ::ffff:7f00:1 꼴(URL이 이렇게 정규화한다)
      const [hi, lo] = s.slice(7).split(':').map((h) => parseInt(h, 16));
      return classifyIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    const head = parseInt(s.split(':')[0] || '0', 16);
    if ((head & 0xfe00) === 0xfc00) return 'private'; // fc00::/7 고유 로컬
    if ((head & 0xffc0) === 0xfe80) return 'private'; // fe80::/10 링크 로컬
    if ((head & 0xff00) === 0xff00) return 'private'; // 다중 송신
    if (s.startsWith('64:ff9b:') || s.startsWith('2001:db8:') || s.startsWith('2001:0db8:') || s.startsWith('100::')) return 'private'; // NAT64·문서용·폐기
    if (head === 0x2002 || (head === 0x2001 && /^2001:0{0,4}:/.test(s))) return 'private'; // 6to4(2002::/16)·Teredo(2001::/32) — 안에 IPv4가 묻혀 사설망으로 갈 수 있다(분리 검수 L4)
    if ((head & 0xffc0) === 0xfec0) return 'private'; // fec0::/10 옛 사이트 로컬
    if (/^0{0,4}:/.test(s) || s.startsWith('::')) return 'private'; // ::/96 옛 IPv4 호환 등
    return 'public';
  }
  return 'invalid';
}
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const isLoopbackHostName = (h) => LOOPBACK_NAMES.has(h) || h.endsWith('.localhost');

export class CustomConnectorError extends Error { constructor(code, message) { super(message); this.code = code; } }

/** 사용자 원격 MCP 주소 검사 — https(공개 주소) 또는 loopback(http·https). 사설망·메타데이터 주소는 IP 글자와 DNS 결과 둘 다 거른다.
    lookup은 시험 이음매(기본 dns.lookup all). 반환: 정규화한 주소 문자열. DNS 재바인딩(검사 뒤 주소가 바뀜)은 이 검사로 막지 못한다 — 연결할 때 다시 부른다. */
export async function checkCustomConnectorUrl(raw, { lang = 'ko', lookup = (h) => dnsLookup(h, { all: true, verbatim: true }) } = {}) {
  const bad = (code, ko, en) => { throw new CustomConnectorError(code, say(lang, ko, en)); };
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { bad('bad_url', '주소 형식이 올바르지 않아요.', 'Not a valid address.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') bad('bad_scheme', 'https 주소만 쓸 수 있어요.', 'Only https addresses are allowed.');
  if (u.username || u.password) bad('userinfo', '주소에 아이디·암호를 넣지 마세요.', 'Do not put a user name or password in the address.');
  if (String(raw).length > 2048) bad('too_long', '주소가 너무 길어요.', 'The address is too long.');
  const host = u.hostname.toLowerCase();
  const literal = classifyIp(host);
  const loopName = isLoopbackHostName(host);
  if (literal === 'loopback' || loopName) return u.toString(); // 이 컴퓨터 — http도 허용(OAuth 2.1 loopback 예외와 같은 판정)
  if (u.protocol !== 'https:') bad('bad_scheme', 'https 주소만 쓸 수 있어요(평문 http는 이 컴퓨터 주소만).', 'Only https addresses are allowed (plain http only for this computer).');
  if (literal === 'private') bad('private', '사설망·내부 주소는 쓸 수 없어요.', 'Private or internal addresses are not allowed.');
  if (literal === 'public') return u.toString();
  if (!host.includes('.') || /\.(local|internal|lan|home\.arpa|intranet|corp)$/.test(host)) bad('private', '사설망·내부 주소는 쓸 수 없어요.', 'Private or internal addresses are not allowed.');
  let addrs;
  try { addrs = await lookup(host); } catch { bad('dns', '주소를 찾지 못했어요(DNS).', 'Could not resolve the address (DNS).'); }
  const list = (Array.isArray(addrs) ? addrs : [addrs]).map((a) => (typeof a === 'string' ? a : a?.address)).filter(Boolean);
  if (!list.length) bad('dns', '주소를 찾지 못했어요(DNS).', 'Could not resolve the address (DNS).');
  // 이름이 loopback·사설 주소로 풀리면 막는다 — 공개 이름으로 이 컴퓨터·내부망의 다른 서비스를 부르게 하는 우회(DNS로 127.0.0.1)
  if (list.some((a) => classifyIp(a) !== 'public')) bad('private', '이 주소는 사설망·내부 주소로 풀려 쓸 수 없어요.', 'This address resolves to a private or internal address.');
  return u.toString();
}

/** 사용자 커넥터 이름 → id(순수). 'custom-' 접두라 기본 카탈로그 id와 겹치지 않는다. 32자(카탈로그 id 규칙). */
export function customConnectorId(name) {
  const base = String(name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
  return `custom-${base || 'mcp'}`;
}
/** 이름 검사(순수) — 1~40자, 제어 문자 없음. */
export function checkCustomConnectorName(name, lang = 'ko') {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > 40 || /[\x00-\x1f\x7f<>]/.test(n)) throw new CustomConnectorError('bad_name', say(lang, '이름은 1~40자로, 꺾쇠·제어 문자 없이 써 주세요.', 'Use a name of 1–40 characters without angle brackets or control characters.'));
  return n;
}

/** 화면 줄에 실을 오류 문구 — 저장된 비밀 값이 섞이지 않게 가린다. */
export const safeError = (s) => maskSecretValues(String(s ?? '')).slice(0, 300);

/* ─── Tailscale(유건 2026-12-09 「아 커넥터에 Tailscale도 추가해줘.」) ───
   연결 방식(리드 결정): Tailscale API 액세스 토큰(tskey-api-…)을 설정 › 비밀 값의 커넥터 전용 칸 TAILSCALE_API_KEY에 두고, tailnet 이름은 비밀이 아닌 설정(기본 '-' = 토큰 자신의 tailnet).
   OAuth 클라이언트(trust credential, devices:core:read 범위)는 다음 선택지로 남긴다.
   API 근거(api.tailscale.com/api/v2 OpenAPI, 2026-12-09 Context7 확인): Bearer 토큰, GET /tailnet/{tailnet}/devices(목록, 쪽 나눔 없음), GET /device/{deviceId}(nodeId 권장).
   도구는 **읽기 전용 둘뿐**이다 — 기기 목록·기기 하나. ACL 편집·키 만들기·기기 승인·삭제는 만들지 않는다(GET 외 메서드를 보내는 코드가 이 파일에 없다).
   결과는 필요한 칸만 골라 돌려준다(name·hostname·Tailscale IP·OS·online·lastSeen·tags) — 기기 키(nodeKey·machineKey)·연결 상세(clientConnectivity)는 싣지 않는다. */
export const TAILSCALE_ID = 'tailscale';
export const TAILSCALE_KEY_NAME = 'TAILSCALE_API_KEY';
export const TAILSCALE_API = 'https://api.tailscale.com/api/v2';
const TS_TIMEOUT_MS = 15_000;
export const TAILNET_RE = /^(-|[A-Za-z0-9][A-Za-z0-9.@_-]{0,127})$/;
const DEVICE_ID_RE = /^[A-Za-z0-9]{1,64}$/;
export const TAILSCALE_TOOLS = Object.freeze([
  Object.freeze({ name: 'tailscale_list_devices', description: 'List the devices in the connected Tailscale tailnet (read-only): id, name (MagicDNS), hostname, Tailscale IPs, OS, online, lastSeen, tags.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }),
  Object.freeze({ name: 'tailscale_get_device', description: 'Get one device of the connected Tailscale tailnet by its id (nodeId from tailscale_list_devices). Read-only.', inputSchema: { type: 'object', properties: { deviceId: { type: 'string' } }, required: ['deviceId'] }, annotations: { readOnlyHint: true } }),
]);

/** 기기 한 대의 화면용 칸(순수) — 열쇠·연결 상세는 뺀다. */
export const tailscaleDeviceView = (d) => ({
  id: String(d?.nodeId || d?.id || ''), name: String(d?.name ?? ''), hostname: String(d?.hostname ?? ''),
  addresses: Array.isArray(d?.addresses) ? d.addresses.map(String) : [], os: String(d?.os ?? ''),
  online: d?.connectedToControl === true, ...(d?.lastSeen ? { lastSeen: String(d.lastSeen) } : {}),
  tags: Array.isArray(d?.tags) ? d.tags.map(String) : [],
});

export class TailscaleError extends Error { constructor(kind, status) { super(`tailscale_${kind}${status ? `_${status}` : ''}`); this.kind = kind; this.status = status; } }
export function tailscaleMessage(kind, lang = 'ko', status) {
  switch (kind) {
    case 'key': return say(lang, 'Tailscale이 토큰을 받지 않았어요(만료·권한). 설정 › 커넥터에서 Tailscale을 다시 연결해 주세요.', 'Tailscale refused the token (expired or no permission). Connect Tailscale again in Settings › Connectors.');
    case 'not_found': return say(lang, 'Tailscale에서 그 tailnet이나 기기를 찾지 못했어요.', 'Tailscale could not find that tailnet or device.');
    case 'limit': return say(lang, 'Tailscale 호출 한도에 걸렸어요. 잠시 뒤에 다시 하세요.', 'Tailscale rate limit reached. Try again later.');
    case 'timeout': return say(lang, 'Tailscale 응답이 15초 안에 오지 않았어요.', 'Tailscale did not answer within 15 seconds.');
    case 'network': return say(lang, 'Tailscale에 연결하지 못했어요(네트워크).', 'Could not reach Tailscale (network).');
    case 'bad_input': return say(lang, '기기 id·tailnet 형식이 올바르지 않아요(기기 id는 tailscale_list_devices의 id).', 'Not a valid device id or tailnet (use an id from tailscale_list_devices).');
    case 'server': return say(lang, `Tailscale 서버 오류예요${status ? `(${status})` : ''}.`, `Tailscale server error${status ? ` (${status})` : ''}.`);
    default: return say(lang, 'Tailscale 응답 형식이 예상과 달랐어요.', 'Tailscale answered in an unexpected format.');
  }
}

/** GET 한 번 — 토큰은 Authorization 머리에만. 응답 본문의 오류 문구는 싣지 않는다(상태 코드만). */
async function tsGet(key, path, { fetchImpl = fetch, base = TAILSCALE_API } = {}) {
  const timeout = AbortSignal.timeout(TS_TIMEOUT_MS);
  let res;
  try { res = await fetchImpl(`${base}${path}`, { method: 'GET', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': 'Argo' }, signal: timeout }); }
  catch { throw new TailscaleError(timeout.aborted ? 'timeout' : 'network'); }
  if (res.status === 401 || res.status === 403) throw new TailscaleError('key', res.status);
  if (res.status === 404) throw new TailscaleError('not_found', 404);
  if (res.status === 429) throw new TailscaleError('limit', 429);
  if (!res.ok) throw new TailscaleError('server', res.status);
  try { return await res.json(); } catch { throw new TailscaleError('format'); }
}
export async function tailscaleListDevices(key, tailnet = '-', opts = {}) {
  if (!TAILNET_RE.test(String(tailnet))) throw new TailscaleError('bad_input');
  const body = await tsGet(key, `/tailnet/${encodeURIComponent(tailnet)}/devices`, opts);
  if (!Array.isArray(body?.devices)) throw new TailscaleError('format');
  return body.devices.map(tailscaleDeviceView);
}
export async function tailscaleGetDevice(key, deviceId, opts = {}) {
  if (!DEVICE_ID_RE.test(String(deviceId ?? ''))) throw new TailscaleError('bad_input');
  return tailscaleDeviceView(await tsGet(key, `/device/${encodeURIComponent(deviceId)}`, opts));
}

/** 에이전트 도구 실행 — callConnectorTool의 Tailscale 갈래. 결과 글은 저장된 비밀 값을 가린 뒤 낸다. */
export async function runTailscaleTool(wsId, tool, args, { lang = 'ko', fetchImpl = fetch, base = TAILSCALE_API } = {}) {
  const fail = (code, text) => ({ ok: false, isError: true, error: code, content: [{ type: 'text', text }] });
  if (!TAILSCALE_TOOLS.some((t) => t.name === tool)) return fail('call_failed', say(lang, `알 수 없는 도구: ${String(tool).slice(0, 40)}`, `Unknown tool: ${String(tool).slice(0, 40)}`));
  const { heldSecretValue } = await import('./agent-secrets.mjs');
  const key = await heldSecretValue(wsId, TAILSCALE_KEY_NAME);
  if (!key) return fail('not_connected', say(lang, "커넥터 'tailscale'이 연결되어 있지 않습니다 — 설정에서 연결해 주세요", "Connector 'tailscale' is not connected — connect it in Settings"));
  const { connectorSetting } = await import('./connectors.mjs');
  const tailnet = (await connectorSetting(wsId, TAILSCALE_ID).catch(() => null))?.tailnet || '-';
  try {
    const out = tool === 'tailscale_list_devices' ? { devices: await tailscaleListDevices(key, tailnet, { fetchImpl, base }) }
      : { device: await tailscaleGetDevice(key, args?.deviceId, { fetchImpl, base }) };
    return { ok: true, isError: false, content: [{ type: 'text', text: maskSecretValues(JSON.stringify(out)) }] };
  } catch (e) {
    return fail(e?.kind === 'key' ? 'reauth_required' : 'call_failed', tailscaleMessage(e?.kind, lang, e?.status));
  }
}

/** API 키 커넥터 표(원격 MCP 기록이 없는 것) — connectors.mjs가 id로 갈라 보낸다. */
export const KEY_CONNECTORS = Object.freeze({
  jev: { secret: JEV_KEY_NAME, tools: [JEV_TOOL], run: (wsId, tool, args, o) => (tool === JEV_TOOL.name ? runJevTool(wsId, args, o) : null) },
  [TAILSCALE_ID]: { secret: TAILSCALE_KEY_NAME, tools: TAILSCALE_TOOLS, run: (wsId, tool, args, o) => runTailscaleTool(wsId, tool, args, o) },
});
