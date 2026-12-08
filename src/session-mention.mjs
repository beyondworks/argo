// '@이름' 줄 = 세션 메시지(유건 요청 2026-12-08 「에이전트끼리 대화할 때 '위임 제한' 두지말고 클로드코드, 코덱스, Orca 에서 다 되는
// '세션 메시지' 기능을 넣어. 자연스럽게 '@'로 대화 가능하도록 해줘.」).
//
// 크루 턴의 **마지막 답 글**에서 `@동료이름`으로 시작하는 줄을 찾아 그 동료에게 세션 메시지(session-msg.mjs)로 보낸다.
// 글자만 보므로 SDK·CLI(codex·gemini·antigravity) 러너가 똑같이 쓴다 — 도구가 없는 러너도 동료에게 말을 걸 수 있다.
//
// 줄 규칙(parseMentions — 순수 함수, 던지지 않는다):
//   - 줄 맨 앞(공백 3칸까지)의 '@' 뒤가 같은 회사 에이전트의 slug 또는 이름과 **정확히** 같고(대소문자·NFC 무시), 바로 뒤가 끝·공백·구두점이면 멘션이다.
//     이름은 긴 것부터 맞춘다(「김 민수」가 「김」보다 먼저). slug 일치가 이름 일치보다 먼저다(slug는 겹치지 않는다).
//   - 같은 줄 맨 앞에 멘션을 여럿 이어 쓸 수 있다(`@민수 @지은 같이 봐 줘` → 두 사람).
//   - 내용 = 그 줄의 나머지 + 다음 줄들(빈 줄·다음 @줄·코드 울타리·인용 줄 전까지). 내용이 비면 보내지 않는다.
//   - 코드 울타리(``` · ~~~) 안, 인용(>) 줄, 들여쓰기 4칸 이상(코드), 문장 중간의 '@'(a@b.com 포함)는 멘션이 아니다.
//   - 이름이 없거나(UNKNOWN) 둘 이상에 걸리면(AMBIGUOUS) 보내지 않고 unknown에 담는다(호출부가 방에 안내 한 줄).
//   - 같은 동료에게 여러 번 쓰면 한 통으로 합친다(나온 순서 유지).
import { listAgents } from './hub.mjs';
import { appendLine } from './thread.mjs';
import { loadCompany } from './workspace.mjs';

const MAX_TOKEN = 40; // 모르는 이름 안내에 싣는 길이
// 동료 이름이 아닌 흔한 @말 — 모르는 이름 안내를 띄우지 않는다(채팅 관용어·문서 주석 태그). 동료 이름과 같으면 이름이 이긴다(먼저 맞춘다).
const RESERVED = new Set(['everyone', 'here', 'channel', 'all', '전체', '모두', 'param', 'returns', 'return', 'throws', 'override', 'deprecated', 'type', 'typedef', 'see', 'example', 'todo', 'note', 'author', 'since', 'version']);
// 이름 바로 뒤에 올 수 있는 글자 — 끝·공백·이 구두점. '.'은 뒤가 공백·끝일 때만(@b.com 같은 주소를 이름 b로 읽지 않게). '-'·'_'는 이름의 일부일 수 있어 넣지 않는다.
const BOUNDARY = new Set([',', ':', ';', '!', '?', ')', ']', '}', '·', '、', '，', '：', '；', '。', '！', '？', '…']);
const isSpace = (ch) => ch === undefined || /\s/u.test(ch);
const norm = (s) => String(s ?? '').normalize('NFC').toLowerCase();

function boundaryAt(s, i) {
  const ch = s[i];
  if (isSpace(ch)) return true;
  if (BOUNDARY.has(ch)) return true;
  if (ch === '.') return isSpace(s[i + 1]);
  return false;
}

/** 이름표 — [{key, agents}] 긴 key부터. slug 일치가 이름 일치를 이긴다(같은 key에 slug 주인이 있으면 그 한 명). */
function buildKeys(agents) {
  const map = new Map(); // key → { slug: agent|null, named: Set<agent> }
  for (const a of agents) {
    if (!a?.slug) continue;
    const ks = norm(a.slug).trim();
    if (ks) { const e = map.get(ks) ?? { slug: null, named: new Set() }; e.slug = a; map.set(ks, e); }
    const kn = norm(a.name).trim();
    if (kn) { const e = map.get(kn) ?? { slug: null, named: new Set() }; e.named.add(a); map.set(kn, e); }
  }
  return [...map.entries()]
    .map(([key, e]) => ({ key, agents: e.slug ? [e.slug] : [...e.named] }))
    .sort((x, y) => y.key.length - x.key.length);
}

/** 줄 머리의 멘션들 — null(멘션 줄 아님) | { targets:[agent], unknown:[{name, code}], rest } */
function leadMentions(line, keys) {
  const m = /^ {0,3}(?=@)/.exec(line);
  if (!m) return null;
  const s = line.normalize('NFC');
  let i = m[0].length;
  const targets = []; const unknown = [];
  let any = false;
  while (s[i] === '@') {
    const low = norm(s.slice(i + 1, i + 1 + 200));
    const hit = keys.find((k) => low.startsWith(k.key) && boundaryAt(s, i + 1 + k.key.length));
    if (hit) {
      any = true;
      if (hit.agents.length > 1) unknown.push({ name: s.slice(i + 1, i + 1 + hit.key.length), code: 'AMBIGUOUS' });
      else targets.push(hit.agents[0]);
      i += 1 + hit.key.length;
    } else {
      // 모르는 이름 — 공백·구두점 전까지를 이름으로 본다. 글자·숫자로 시작하지 않으면(`@ 내용`, `@@`, `@/path`) 멘션 줄이 아니다.
      let j = i + 1;
      while (j < s.length && !boundaryAt(s, j) && s[j] !== '@') j += 1;
      const token = s.slice(i + 1, j);
      if (!/^[\p{L}\p{N}]/u.test(token)) break;
      any = true;
      if (!RESERVED.has(norm(token))) unknown.push({ name: token.slice(0, MAX_TOKEN), code: 'UNKNOWN' });
      i = j;
    }
    // 다음 멘션으로 — 공백·쉼표만 건너뛴다
    let k = i;
    while (k < s.length && (s[k] === ',' || s[k] === '，' || /\s/u.test(s[k]))) k += 1;
    if (s[k] === '@') { i = k; continue; }
    break;
  }
  if (!any) return null;
  const rest = s.slice(i).replace(/^[\s,:;，：；·]+/u, '').trimEnd();
  return { targets, unknown, rest };
}

/**
 * 답 글에서 멘션 줄을 뽑는다. agents = listAgents 모양({slug, name}). 던지지 않는다.
 * 반환 { mentions: [{ slug, name, message }](처음 나온 순서), unknown: [{ name, code }](이름별 한 번) }
 */
export function parseMentions(text, agents = []) {
  const out = new Map(); const unknown = new Map();
  try {
    const keys = buildKeys(Array.isArray(agents) ? agents : []);
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    let fence = null; // { ch, len }
    let cur = null;   // { targets, parts }
    const close = () => {
      if (!cur) return;
      const message = cur.parts.join('\n').trim();
      if (message) {
        for (const a of cur.targets) {
          const e = out.get(a.slug) ?? { slug: a.slug, name: a.name ?? a.slug, parts: [] };
          e.parts.push(message); out.set(a.slug, e);
        }
      }
      cur = null;
    };
    for (const line of lines) {
      const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (f && f[1][0] === fence.ch && f[1].length >= fence.len && !line.slice(f[0].length).trim()) fence = null;
        continue;
      }
      if (f) { close(); fence = { ch: f[1][0], len: f[1].length }; continue; }
      if (!line.trim() || /^ {0,3}>/.test(line)) { close(); continue; }
      const lead = leadMentions(line, keys);
      if (lead) {
        close();
        for (const u of lead.unknown) if (!unknown.has(norm(u.name))) unknown.set(norm(u.name), u);
        if (lead.targets.length) cur = { targets: lead.targets, parts: [lead.rest] };
        continue;
      }
      if (cur) cur.parts.push(line);
    }
    close();
  } catch { /* 순수 파서 — 예외 없이 지금까지 모은 것만 */ }
  return {
    mentions: [...out.values()].map((e) => ({ slug: e.slug, name: e.name, message: e.parts.join('\n\n') })),
    unknown: [...unknown.values()],
  };
}

/** 모델이 읽는 안내 한 단락 — 이 턴에서 @줄을 보낼 수 있을 때만(runChat이 mentionOn·동료 있음을 확인하고 붙인다). SDK·CLI 프롬프트가 같은 글을 쓴다. */
export function mentionPrompt(peers, lang = 'ko') {
  if (!peers?.length) return '';
  const names = peers.slice(0, 30).map((a) => a.name || a.slug).join(', ');
  const ex = peers[0].name || peers[0].slug;
  return lang === 'en'
    ? `\n## Talking to colleagues\nTo talk to a colleague agent, start a line of your answer with @name (e.g. "@${ex} could you review this table?"). That line and the lines right after it (up to a blank line) go into the colleague's ongoing session; when they answer, you wake up with the answer — do not wait, finish this answer now. Colleagues: ${names}. @ inside code blocks, quotes (>) or mid-sentence is not sent. Don't call a colleague just to say thanks.\n`
    : `\n## 동료에게 말 걸기\n동료 에이전트에게 말을 걸려면 답에서 한 줄을 @이름으로 시작하라(예: "@${ex} 이 표 검토해 줄래?"). 그 줄과 바로 이어진 줄(빈 줄 전까지)이 그 동료가 이어 가던 세션에 들어가고, 동료가 답하면 네가 그 답을 받고 다시 깨어난다 — 기다리지 말고 지금 답을 마무리하라. 동료: ${names}. 코드 블록·인용(>) 안이나 문장 중간의 @는 보내지 않는다. 고맙다는 말만 하려고 부르지 마라.\n`;
}

/** 이 턴에서 @줄을 보낼 수 있는가 — 세션 메시지 도구를 싣는 조건(chat.mjs sessionToolFor)과 같다 + 손님·목표 회차 제외.
    mirrorCtx가 있는 턴(메신저·메신저 규칙·회의실·텔레그램·슬랙·공유 목적지)은 전부 제외 — 받는 크루의 전역 세션에 다른 사람이 보는 대화를 섞지 않는다. */
export function mentionAllowed({ mirrorCtx = null, source = null, sessCtx = null, hop = 0, cap = 0, guest = false, goalTurn = null } = {}) {
  if (guest || mirrorCtx || goalTurn) return false;
  if (!sessCtx || sessCtx.blocked) return false;
  if (source === 'compete' || source === 'trial' || source === 'room') return false;
  return hop < cap;
}

async function mentionNotice(ws, room, unknown, lang) {
  if (!unknown.length) return;
  const list = unknown.map((u) => `@${u.name}`).join(', ');
  const amb = unknown.some((u) => u.code === 'AMBIGUOUS');
  const text = lang === 'en'
    ? `Not sent: no single colleague matches ${list}${amb ? ' (more than one agent has that name — use the slug)' : ''}.`
    : `보내지 않음: ${list}에 맞는 동료가 한 명으로 정해지지 않습니다${amb ? '(같은 이름이 여럿 — slug로 불러 주세요)' : ''}.`;
  await appendLine(ws, room, { who: 'crew', text, src: { kind: 'session', dir: 'notice', code: 'mention', names: unknown.map((u) => u.name), ...(amb ? { ambiguous: true } : {}) } })
    .catch((e) => console.error(`[argo] @ 안내 기록 실패(${ws}/${room}):`, e?.message ?? e));
}

/**
 * 턴이 끝난 뒤 답 글의 @줄을 세션 메시지로 보낸다(chat()의 바깥 프레임이 한 번 부른다).
 * ctx = { hop, chain, sessCtx:{relaxed, tree}, skip:Set<slug>(이미 도구로 보냈거나 답이 자동으로 가는 상대), max(남은 전송 수) }
 * 반환: { sent:[slug], skipped:[slug], unknown:[name] } — 실패는 삼키고(턴 결과를 바꾸지 않는다) 로그·안내로 남긴다.
 */
export async function dispatchMentions(ws, slug, reply, { hop = 0, chain = [], sessCtx = {}, skip = new Set(), max = 10 } = {}) {
  const res = { sent: [], skipped: [], unknown: [] };
  if (typeof reply !== 'string' || !reply.includes('@')) return res;
  const agents = (await listAgents(ws).catch(() => [])).filter((a) => String(a.runner ?? '').toLowerCase() !== 'http');
  const { mentions, unknown } = parseMentions(reply, agents);
  if (!mentions.length && !unknown.length) return res;
  const lang = (await loadCompany(ws).catch(() => ({}))).lang === 'en' ? 'en' : 'ko';
  const { sendSessionMessage } = await import('./session-msg.mjs');
  let tree = sessCtx?.tree ?? null;
  let left = Math.max(0, Math.floor(Number(max) || 0));
  for (const m of mentions) {
    if (m.slug === slug || skip.has(m.slug)) { res.skipped.push(m.slug); continue; } // 자기 자신 · 이미 보낸 상대 · 답이 자동으로 가는 상대
    if (left <= 0) { res.skipped.push(m.slug); continue; }
    try {
      const r = await sendSessionMessage(ws, { room: slug, sender: { slug }, to: m.slug, message: m.message, hop, chain, relaxed: sessCtx?.relaxed === true, tree });
      tree = r?.tree ?? tree; // 같은 턴의 다음 전송이 같은 예산을 이어 쓴다
      left -= 1;
      res.sent.push(m.slug);
    } catch (e) {
      // CHAIN_CAP·TREE_CAP은 sendSessionMessage가 방에 안내를 남긴다. DUP(이미 답을 기다리는 중)은 조용히 건너뛴다.
      if (!['CHAIN_CAP', 'TREE_CAP', 'DUP'].includes(e?.code)) console.error(`[argo] @${m.name} 세션 메시지 실패(${ws}/${slug}):`, e?.message ?? e);
      res.skipped.push(m.slug);
    }
  }
  res.unknown = unknown.map((u) => u.name);
  await mentionNotice(ws, slug, unknown, lang);
  return res;
}
