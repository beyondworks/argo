// 메일(Gmail) — 좌측 레일 「메일」 화면의 서버 몫. 사내 그룹웨어 메일 서버 함수(api/mail/[op].js·server/gmail.js)의 동작을 Argo 계정 층(google-account.mjs) 위로 옮겼다.
// 요청 원문(2026-12-09)은 PR 본문과 test/mail-api.test.mjs 머리에 둔다.
//
// 계약(화면 app/c/[ws]/email/api.mjs 머리 주석과 같은 op 이름·모양):
//  - 사람 화면 전용 경로다(라우트가 guardCompany + CSRF, 서버 전역 agent-peer 가드가 에이전트 프로세스의 직접 호출을 막는다).
//    에이전트의 메일 쓰기는 커넥터(google-rest.mjs — 보내기 없음)와 결재 게이트(connectors.mjs)로만 간다. 이 모듈은 커넥터 도구 목록에 들어가지 않는다.
//  - 메일 본문은 저장하지 않는다 — 볼 때 Gmail에서 읽는다. 목록 머리(envelope)만 이 프로세스 메모리에 잠시 둔다(회사 폴더에 쓰면 동기화로
//    클라우드 저장소에 올라간다 — 메일 내용이 기기 밖으로 나가지 않게). 변경 번호(historyId)는 화면이 들고 있다(서버 쓰기 0).
//  - 오류: GoogleError { code, status, retryAfter? } — expired·rate_limited·not_configured·scope_needed·not_found·server(+ input·too_big).
//  - 보내기·초안 쓰기는 자동으로 다시 보내지 않는다(두 번 나가지 않게). 읽기·라벨 바꾸기만 짧은 요청 제한(≤2초)에서 한 번 다시.
//  - 부하: 화면이 보이는 동안 30초마다 sync 1회(계정 수와 무관하게 요청 하나) → 계정마다 history.list 1회(+ 바뀐 메일 수만큼 머리 읽기, 30통 넘으면 reset).
import { googleCaller, googleEndpoint, SCOPE, GoogleError, accountAddress, startGoogleConnect, disconnectGoogleAccount, listGoogleAccounts, googleClient } from './google-account.mjs';
import { CONFIRM_OPS, issueConfirm, consumeConfirm, confirmView, peekConfirm, sha } from './mail-confirm.mjs';
import { parseAddressList } from './address-list.mjs';

const fail = (code, status, extra) => new GoogleError(code, status, extra);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = 30;
const META_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date'];
const META = new URLSearchParams([['format', 'metadata'], ...META_HEADERS.map((h) => ['metadataHeaders', h])]);
const SMALL_RAW = 3 * 1024 * 1024;       // 이보다 큰 메시지는 Gmail 올리기 주소(multipart)로
const ATTACH_MAX = 20 * 1024 * 1024;     // 화면이 싣는 첨부 + 다시 싣는 원문 첨부 합계(Gmail 25MB 한도 안)
export const VIEWS = ['inbox', 'unread', 'starred', 'drafts', 'sent', 'archive', 'trash'];
/** Gmail id 모양만 — 경로 조각에 들어가므로 다른 자원으로 새지 않게 */
const gid = (v) => { const s = String(v ?? ''); if (!/^[A-Za-z0-9_-]{1,200}$/.test(s)) throw fail('input', 400); return s; };
/** 첨부 id — Gmail attachmentId는 수백 자가 흔하다(분리 검수 중간 1). 모양만 본다 */
const attId = (v) => { const s = String(v ?? ''); if (!/^[A-Za-z0-9_-]{1,4096}$/.test(s)) throw fail('input', 400); return s; };

/* ─── 메시지 모양(순수) — 그룹웨어 server/gmail.js와 같다 ─── */
/** RFC 2047 인코딩 단어 풀기 */
export function decodeWords(s) {
  return String(s ?? '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=(\s+(?==\?))?/g, (_, cs, enc, text) => {
    const bytes = enc.toUpperCase() === 'B' ? Buffer.from(text, 'base64')
      : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    try { return new TextDecoder(cs).decode(bytes); } catch { return bytes.toString('utf8'); }
  });
}
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const codePoint = (n, m) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const entities = (s) => String(s ?? '').replace(/&(#\d{1,8}|#x[0-9a-f]{1,8}|\w{1,32});/gi, (m, e) => (e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1), m) : ENT[e.toLowerCase()] ?? m));
const tidy = (s) => String(s ?? '').replace(/[͏­​-‏⁠﻿]/g, '').replace(/\s+/g, ' ').trim();
const HEADER_CAP = 2_000;
/** 'Kim <kim@x.com>' → { name, addr } — 문자열 찾기로 선형(ReDoS 없음) */
export function parseAddress(v) {
  const s = decodeWords(String(v ?? '').slice(0, HEADER_CAP)).trim();
  const lt = s.endsWith('>') ? s.lastIndexOf('<') : -1;
  if (lt < 0 || lt >= s.length - 2) return { name: s, addr: s };
  const addr = s.slice(lt + 1, -1).trim();
  const name = s.slice(0, lt).trim().replace(/^"|"$/g, '').trim();
  return { name: name || addr, addr };
}
const header = (msg, name) => (msg?.payload?.headers ?? []).find((h) => String(h?.name).toLowerCase() === name.toLowerCase())?.value ?? '';
/** 라벨 → 메일함 하나(초안 > 받은편지함 > 보낸편지함 > 보관함, 휴지통·스팸은 따로) */
export function folderOf(labels = []) {
  if (labels.includes('TRASH')) return 'trash';
  if (labels.includes('SPAM')) return 'spam';
  if (labels.includes('DRAFT')) return 'drafts';
  if (labels.includes('INBOX')) return 'inbox';
  if (labels.includes('SENT')) return 'sent';
  return 'archive';
}
/** 목록 한 줄(format=metadata) — 화면 계약의 메일 한 통 */
export function envelope(msg, account) {
  const from = parseAddress(header(msg, 'From'));
  const labels = msg?.labelIds ?? [];
  return {
    id: `${account}.${msg.id}`, gid: msg.id, account, threadId: msg.threadId,
    from: from.name, addr: from.addr, to: decodeWords(header(msg, 'To')), subject: decodeWords(header(msg, 'Subject')),
    snippet: tidy(entities(msg.snippet)), at: new Date(Number(msg.internalDate) || Date.parse(header(msg, 'Date')) || 0).toISOString(),
    unread: labels.includes('UNREAD'), starred: labels.includes('STARRED'), folder: folderOf(labels), labels,
    ...(msg?.payload?.mimeType === 'multipart/mixed' ? { hasAttach: true } : {}), // 머리만 받은 목록에서 첨부 여부는 최상위 형식으로 가늠한다
  };
}
/** history.list → 바뀐 id와 지워진 id(초안 제외, 추가 뒤 지운 것은 지운 쪽만) */
export function historyChanges(res) {
  const touched = new Set(), gone = new Set();
  for (const h of res?.history ?? []) {
    for (const x of h.messagesAdded ?? []) if (x.message?.id && !(x.message.labelIds ?? []).includes('DRAFT')) touched.add(x.message.id);
    for (const x of [...(h.labelsAdded ?? []), ...(h.labelsRemoved ?? [])]) if (x.message?.id && !(x.message.labelIds ?? []).includes('DRAFT')) touched.add(x.message.id);
    for (const x of h.messagesDeleted ?? []) if (x.message?.id) gone.add(x.message.id);
  }
  for (const id of gone) touched.delete(id);
  return { touched: [...touched], gone: [...gone] };
}
export async function mapLimit(items, n, fn) {
  const list = [...items], out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
  }));
  return out;
}
const b64 = (d) => Buffer.from(String(d ?? ''), 'base64url').toString('utf8');
/** 본문(format=full) — html·text, 첨부는 이름·크기만, 본문 속 그림(cid) 따로 */
export function content(msg) {
  let html = null, text = null;
  const attachments = [], inline = [];
  const walk = (p) => {
    if (!p) return;
    const cid = (p.headers ?? []).find((h) => String(h.name).toLowerCase() === 'content-id')?.value?.replace(/^<|>$/g, '');
    if (cid && /^image\//.test(p.mimeType) && (p.body?.attachmentId || p.body?.data)) inline.push({ cid, type: p.mimeType, id: p.body.attachmentId ?? null, data: p.body.data ?? null, size: p.body.size ?? 0 });
    else if (p.filename && p.body?.attachmentId) attachments.push({ id: p.body.attachmentId, name: decodeWords(p.filename), type: p.mimeType, size: p.body.size ?? 0 });
    else if (p.mimeType === 'text/html' && html === null && p.body?.data) html = b64(p.body.data);
    else if (p.mimeType === 'text/plain' && text === null && p.body?.data) text = b64(p.body.data);
    (p.parts ?? []).forEach(walk);
  };
  walk(msg?.payload);
  return {
    html, text, attachments, inline,
    cc: decodeWords(header(msg, 'Cc')), to: decodeWords(header(msg, 'To')), messageId: header(msg, 'Message-ID') || header(msg, 'Message-Id'),
    references: header(msg, 'References'), inReplyTo: header(msg, 'In-Reply-To'),
  };
}
/** 본문 속 그림(cid:) → data: 주소 */
export function inlineImages(html, images) {
  if (!html) return html;
  return html.replace(/(["'(])cid:([^"')\s>]+)/gi, (m, q, cid) => {
    let key = cid; try { key = images[cid] ? cid : decodeURIComponent(cid); } catch { /* 그대로 */ }
    const i = images[key];
    return i && /^image\/[\w.+-]+$/.test(i.type) ? `${q}data:${i.type};base64,${Buffer.from(i.data, 'base64url').toString('base64')}` : m;
  });
}
/** 원문 첨부 싣기 — keep(이름·크기)에 든 것만, keep이 없으면 전부 */
export function pickCarry(attachments = [], keep) {
  if (!Array.isArray(keep)) return attachments;
  const want = keep.map((k) => `${k?.name}\u0000${Number(k?.size) || 0}`);
  return attachments.filter((a) => want.includes(`${a.name}\u0000${Number(a.size) || 0}`));
}

/* ─── 보내기 MIME ─── */
const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim(); // 헤더 주입 차단
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
const wrap = (buf) => buf.toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');
/** RFC 5322 메시지 바이트. attachments: [{ name, type, data(base64) | bytes(Buffer) }] */
export function buildMime({ from, to, cc, subject, text, html, inReplyTo, references, attachments = [] }, boundary = `argo-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`) {
  const head = [
    from && `From: ${clean(from)}`, `To: ${clean(to)}`, cc && clean(cc) && `Cc: ${clean(cc)}`, `Subject: ${word(clean(subject))}`,
    inReplyTo && `In-Reply-To: ${clean(inReplyTo)}`, (references || inReplyTo) && `References: ${clean([references, inReplyTo].filter(Boolean).join(' '))}`,
    'MIME-Version: 1.0',
  ].filter(Boolean);
  const plain = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(String(text ?? ''), 'utf8'))];
  const alt = `${boundary}-alt`;
  const textPart = typeof html === 'string' && html ? [`Content-Type: multipart/alternative; boundary="${alt}"`, '', `--${alt}`, ...plain,
    `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(html, 'utf8')), `--${alt}--`] : plain;
  const lines = !attachments.length ? [...head, ...textPart] : [
    ...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, ...textPart,
    ...attachments.flatMap((a) => {
      const name = clean(a.name) || 'file';
      const type = /^[\w.+-]+\/[\w.+-]+$/.test(clean(a.type)) ? clean(a.type) : 'application/octet-stream';
      return [`--${boundary}`, `Content-Type: ${type}; name="${word(name).replace(/"/g, '')}"`, 'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${word(name).replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`, '', wrap(Buffer.isBuffer(a.bytes) ? a.bytes : Buffer.from(String(a.data ?? ''), 'base64'))];
    }),
    `--${boundary}--`,
  ];
  return Buffer.from(lines.join('\r\n'));
}

/** 폴더 → Gmail 조회 조건(그룹웨어와 같다). 임시 보관함은 drafts.list(초안 id가 있어야 고치고 보낸다) */
export const FOLDER_QUERY = {
  inbox: { labelIds: 'INBOX' }, sent: { labelIds: 'SENT' }, drafts: { labelIds: 'DRAFT' },
  archive: { q: '-in:inbox -in:sent -in:drafts -in:spam -in:trash -in:chats' },
  unread: { q: 'in:inbox is:unread' }, starred: { q: 'is:starred' }, trash: { labelIds: 'TRASH', includeSpamTrash: 'true' },
};
// 첨부를 새 탭에서 바로 열어도 되는 형식 — 앱 출처에서 스크립트가 돌 수 있는 html·svg·xml은 빼고 내려받기로(그룹웨어 viewable.js와 같다)
export const VIEWABLE = /^(application\/pdf|image\/(png|jpe?g|gif|webp|avif|bmp)|text\/plain|audio\/[\w.+-]+|video\/[\w.+-]+)$/i;

/* ─── 목록 머리 메모리 캐시 — 계정·메일 id별, 바뀌면(sync·쓰기) 지운다. 프로세스 재시작이면 비어 다시 받는다 ─── */
const ENV_CAP = 5_000;
const envCache = new Map(); // `${ws}:${account}:${gid}` → 메일 한 통
const ck = (ws, account, g) => `${ws}:${account}:${g}`;
const cachePut = (ws, account, m) => { envCache.delete(ck(ws, account, m.gid)); envCache.set(ck(ws, account, m.gid), m); if (envCache.size > ENV_CAP) envCache.delete(envCache.keys().next().value); };
const cacheDrop = (ws, account, g) => envCache.delete(ck(ws, account, g));
export function _mailCacheClear() { envCache.clear(); }

/* ─── Gmail 호출 ─── */
async function gmailFor(ws, account, scope = SCOPE.mail) {
  const call = await googleCaller(ws, account, scope);
  const G = googleEndpoint('gmail');
  /** retry: 같은 요청을 다시 보내도 결과가 같은 것(읽기·라벨)만 — 요청 제한이 2초 이하면 한 번 쉬고 다시 */
  return async (method, path, { body, retry = method === 'GET', raw = false, headers } = {}) => {
    for (let attempt = 0; ; attempt++) {
      try { return await call(method, `${G}${path}`, { body, raw, headers }); } catch (e) {
        if (e.code !== 'rate_limited' || !retry || attempt > 0 || (e.retryAfter ?? 1) > 2) throw e;
        await sleep(Math.max(0.2, e.retryAfter ?? 1) * 1000);
      }
    }
  };
}
async function uploadMessage(ws, account, { method, path, meta = {}, wrapBody }, mime) {
  const gm = await gmailFor(ws, account);
  if (mime.length <= SMALL_RAW) return gm(method, path, { body: wrapBody({ ...meta, raw: mime.toString('base64url') }) });
  const call = await googleCaller(ws, account, SCOPE.mail);
  const b = `argo-up-${Math.random().toString(36).slice(2, 12)}`;
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(wrapBody(meta))}\r\n--${b}\r\nContent-Type: message/rfc822\r\n\r\n`), mime, Buffer.from(`\r\n--${b}--\r\n`)]);
  return call(method, `${googleEndpoint('gmailUpload')}${path}?uploadType=multipart`, { body, headers: { 'content-type': `multipart/related; boundary=${b}` } });
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
/** 화면 값 — 한도를 넘으면 자르지 않고 거절(400). 확인 창이 보인 것과 나가는 것이 달라지지 않게 어디서도 자르지 않는다 */
const strict = (v, max) => { if (v === undefined || v === null) return ''; if (typeof v !== 'string' || v.length > max) throw fail('input', 400); return v; };
function partsOf(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > 20) throw fail('input', 400);
  let total = 0;
  const out = list.map((a) => {
    const data = typeof a?.data === 'string' ? a.data : '';
    if (!/^[A-Za-z0-9+/=\s]*$/.test(data)) throw fail('input', 400);
    total += Math.floor(data.length * 3 / 4);
    return { name: strict(a?.name, 200), type: strict(a?.type, 200), data };
  });
  if (total > ATTACH_MAX) throw fail('too_big', 413);
  return out;
}
async function carried(gm, carry, keep) {
  if (!carry || typeof carry !== 'object') return [];
  const id = gid(carry.id);
  const msg = carry.from === 'draft' ? (await gm('GET', `/drafts/${id}?format=full`))?.message : await gm('GET', `/messages/${id}?format=full`);
  if (!msg) return [];
  const list = pickCarry(content(msg).attachments, keep).slice(0, 20);
  if (list.reduce((n, a) => n + (Number(a.size) || 0), 0) > ATTACH_MAX) throw fail('too_big', 413);
  return mapLimit(list, 3, async (a) => ({ name: a.name, type: a.type, bytes: Buffer.from((await gm('GET', `/messages/${encodeURIComponent(msg.id)}/attachments/${encodeURIComponent(a.id)}`)).data ?? '', 'base64url') }));
}
/** 화면이 보낸 메시지 칸만 — From은 화면 값을 쓰지 않고 그 계정 주소로 고정한다(다른 주소를 사칭하지 않게) */
async function messageOf(ws, gm, m) {
  const address = await accountAddress(ws, m.account);
  if (!address) throw fail('not_found', 404);
  const extra = await carried(gm, m.carry, m.keep);
  const attachments = [...partsOf(m.attachments), ...extra];
  return {
    from: address, to: bareList(strict(m.to, 5000)), cc: bareList(strict(m.cc, 5000)), subject: strict(m.subject, 1000), text: strict(m.text, 2_000_000),
    html: m.html ? strict(m.html, 5_000_000) : undefined,
    inReplyTo: strict(m.inReplyTo, 1000), references: strict(m.references, 5000), attachments,
  };
}

/** 확인 창 글 도우미 — 제어·서식 글자(\p{Cc}·\p{Cf}: 양방향 표시·폭 없는 글자 포함)와 줄바꿈을 지운 한 줄 */
const oneLine = (v) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
export const MAX_RECIPIENTS = 50;
const PLAIN_ADDR = /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** 나가는 메시지 바이트 하나 — 경계 문자열을 내용 해시로 정해 같은 입력이면 같은 바이트(확인 때 만든 것과 보낼 때 만든 것을 바이트로 비교한다) */
function mimeOf(msg) {
  const canon = JSON.stringify({ ...msg, attachments: msg.attachments.map((a) => ({ name: a.name, type: a.type, d: sha(Buffer.isBuffer(a.bytes) ? a.bytes : String(a.data ?? '')) })) });
  return buildMime(msg, `argo-${sha(canon).slice(0, 32)}`);
}

/**
 * 화면이 넣은 받는 사람 칸 → 나갈 머리 값: **맨 주소(addr-spec)만** ', '로(표시 이름·주석·그룹 이름은 버린다). 표시 이름의 한글 등 8비트 글자는 읽되 버린다.
 * 읽지 못하거나 점 원자 주소가 아니면 400. 빈 칸은 ''.
 */
function bareList(v) {
  if (!String(v ?? '').trim()) return '';
  const r = parseAddressList(v, { allow8bit: true });
  if (!r.ok) throw fail('input', 400);
  for (const mb of r.mailboxes) if (!PLAIN_ADDR.test(mb.address)) throw fail('input', 400);
  return [...new Set(r.mailboxes.map((mb) => mb.address))].join(', ');
}

/** 머리 블록 하나(줄 시작부터 빈 줄까지) → { fields: [[이름(소문자), 값]], body }. 접힌 줄을 잇고, 이름에 공백·콜론 없는 줄이 있으면 400 */
function headerBlock(text) {
  const m = /\r?\n\r?\n/.exec(text);
  const head = m ? text.slice(0, m.index) : text;
  const body = m ? text.slice(m.index + m[0].length) : '';
  const lines = [];
  for (const l of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(l)) { if (!lines.length) throw fail('input', 400); lines[lines.length - 1] += ` ${l.trim()}`; continue; }
    if (!l) continue;
    if (!/^[!-9;-~]+:/.test(l)) throw fail('input', 400); // 머리 이름 = 콜론 앞의 보이는 ASCII(공백 없음)
    lines.push(l);
  }
  return { fields: lines.map((l) => { const c = l.indexOf(':'); return [l.slice(0, c).toLowerCase(), l.slice(c + 1).trim()]; }), body };
}
/** 'type/sub; a=b; c="d e"' → { type, params } — 따옴표 안의 ';'를 나누지 않는다 */
function headerParams(v) {
  const parts = [];
  let cur = '', q = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\' && q && i + 1 < v.length) { cur += v[++i]; continue; }
    if (c === '"') { q = !q; continue; }
    if (c === ';' && !q) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  const params = {};
  for (const x of parts.slice(1)) { const e = x.indexOf('='); if (e > 0) params[x.slice(0, e).trim().toLowerCase()] = x.slice(e + 1).trim(); }
  return { type: parts[0].trim().toLowerCase(), params };
}
/** MIME 파라미터 파일 이름 — RFC 2231 filename*(charset''퍼센트) 먼저, 그다음 filename/name(인코딩 단어). 이름 글 안의 글은 해석하지 않는다 */
function paramName(params) {
  for (const k of ['filename*', 'name*']) {
    const v = params[k];
    if (v) { const m = /^([\w-]*)'[^']*'(.*)$/.exec(v); if (m) { try { return Buffer.from(decodeURIComponent(m[2]), 'utf8').toString('utf8'); } catch { /* 아래 */ } } }
  }
  for (const k of ['filename', 'name']) if (params[k]) return decodeWords(params[k]);
  return '';
}
/** MIME 잎 파트(본문 글 칸이 아닌 것 = 첨부)를 모두 — 깊이 10·파트 100까지. 본문 글은 머리로 읽지 않는다 */
function mimeAttachments(text, depth = 0, out = []) {
  if (depth > 10 || out.length > 100) throw fail('input', 400);
  const { fields, body } = headerBlock(text);
  const get = (k) => fields.filter(([n]) => n === k).map(([, v]) => v).join('; ');
  const ct = headerParams(get('content-type') || 'text/plain');
  const cd = headerParams(get('content-disposition') || '');
  if (ct.type.startsWith('multipart/')) {
    const b = ct.params.boundary;
    if (!b) throw fail('input', 400);
    const parts = [];
    let cur = null;
    for (const line of body.split(/\r?\n/)) {
      if (line === `--${b}` || line === `--${b}--`) { if (cur !== null) parts.push(cur.join('\r\n')); cur = line === `--${b}--` ? null : []; if (line === `--${b}--`) break; continue; }
      if (cur !== null) cur.push(line);
    }
    for (const part of parts) mimeAttachments(part, depth + 1, out);
    return out;
  }
  const name = paramName(cd.params) || paramName(ct.params);
  const textBody = (ct.type === 'text/plain' || ct.type === 'text/html') && cd.type !== 'attachment' && !name;
  if (depth > 0 && !textBody) out.push(name || '(이름 없음 / no name)');
  return out;
}

/**
 * 나갈 원문(RFC 5322 메시지 바이트)에서 확인 창에 보일 것을 읽는다 — **보낼 바이트 그대로**에서 읽으므로 보인 것과 나가는 것이 다를 수 없다.
 * 거절(400 input): 짝 없는 CR, 머리 이름 앞뒤 공백·콜론 없는 머리 줄, Resent-* 머리, 받는 사람·보낸 사람 칸의 주석 괄호·역슬래시·
 * 「@ , < > " \」가 든 따옴표 글, RFC 5322로 못 읽음, 점 원자 주소가 아닌 주소(따옴표 local-part·도메인 리터럴), 받는 사람 0명.
 * From이 계정 주소 하나가 아니면 from_not_account, 받는 사람 50명 초과면 too_many_recipients.
 */
export function rawSummary(raw, account) {
  const text = Buffer.isBuffer(raw) ? raw.toString('latin1') : String(raw);
  if (/\r(?!\n)/.test(text)) throw fail('input', 400); // 짝 없는 CR — 읽는 쪽마다 줄을 다르게 나눌 수 있다
  const { fields } = headerBlock(text);
  if (fields.some(([k]) => k.startsWith('resent-'))) throw fail('input', 400);
  const all = (name) => fields.filter(([k]) => k === name).map(([, v]) => v);
  const addrs = (name) => {
    const out = [];
    for (const v of all(name)) {
      if (/[()\\]/.test(v) || [...v.matchAll(/"([^"]*)"/g)].some((m) => /[@,<>"\\]/.test(m[1]))) throw fail('input', 400); // 파서마다 갈리는 문법은 받지 않는다
      const r = parseAddressList(v);
      if (!r.ok) throw fail('input', 400);
      for (const mb of r.mailboxes) { if (!PLAIN_ADDR.test(mb.address)) throw fail('input', 400); out.push(mb.address.toLowerCase()); }
    }
    return [...new Set(out)];
  };
  const from = addrs('from');
  if (all('from').length !== 1 || from.length !== 1 || from[0] !== String(account).toLowerCase()) throw fail('from_not_account', 400);
  const to = addrs('to'), cc = addrs('cc'), bcc = addrs('bcc');
  const n = new Set([...to, ...cc, ...bcc]).size;
  if (!n) throw fail('input', 400);
  if (n > MAX_RECIPIENTS) throw fail('too_many_recipients', 400);
  const subject = oneLine(decodeWords(all('subject').join(' ')));
  return { from: from[0], to, cc, bcc, subject, attachments: mimeAttachments(text).map((x) => oneLine(x)) };
}
const SUBJECT_SHOW = 1000, NAME_SHOW = 200;
const shown = (v, max, en) => (v.length <= max ? v : `${v.slice(0, max)}…(${en ? `${v.length} chars` : `총 ${v.length}자`})`);
/**
 * 확인 창 글 — 첫 줄 받는 사람 총수(To·Cc·Bcc), 그다음 숨은 참조 → 계정과 다른 도메인 → 나머지 순서로 주소를 한 줄에 하나씩 전부.
 * 제목·첨부 이름은 다 보이고, 너무 길면 「…(총 N자)」로 자른 것을 드러낸다. 보낸 뒤 지울 초안이 있으면 그 줄.
 */
function summaryText(sm, en, { kind, deletesDraft = false, account = '' } = {}) {
  const own = String(account).slice(String(account).lastIndexOf('@') + 1).toLowerCase();
  const dom = (x) => x.slice(x.lastIndexOf('@') + 1);
  const total = new Set([...sm.to, ...sm.cc, ...sm.bcc]).size;
  const L = { to: en ? 'To' : '받는 사람', cc: en ? 'Cc' : '참조', bcc: en ? 'Bcc' : '숨은 참조' };
  const rows = [...sm.bcc.map((x) => [L.bcc, x]), ...[...sm.to.map((x) => [L.to, x]), ...sm.cc.map((x) => [L.cc, x])].sort((a, b) => Number(dom(a[1]) === own) - Number(dom(b[1]) === own))];
  return [
    en ? `Recipients: ${total} in total (To ${sm.to.length} · Cc ${sm.cc.length} · Bcc ${sm.bcc.length})` : `받는 사람 총 ${total}명 (받는 사람 ${sm.to.length} · 참조 ${sm.cc.length} · 숨은 참조 ${sm.bcc.length})`,
    ...rows.map(([label, x]) => `  ${label}${dom(x) !== own ? (en ? ' [other domain]' : ' [다른 도메인]') : ''}: ${x}`),
    `${en ? 'From' : '보내는 계정'}: ${sm.from}`,
    `${en ? 'Subject' : '제목'}: ${sm.subject ? shown(sm.subject, SUBJECT_SHOW, en) : (en ? '(no subject)' : '(제목 없음)')}`,
    ...(sm.attachments.length ? [`${en ? 'Attachments' : '첨부'} (${sm.attachments.length}):`, ...sm.attachments.map((x) => `  ${shown(x, NAME_SHOW, en)}`)] : []),
    ...(kind === 'draft' ? [en ? '(sent exactly as saved in Drafts)' : '(임시 보관함에 저장된 그대로 보냅니다)'] : []),
    ...(deletesDraft ? [en ? 'Deletes 1 draft after sending' : '보낸 뒤 초안 1개를 지웁니다'] : []),
  ].join('\n');
}
/** 초안 원문 — { raw(base64url), threadId, hash } */
async function draftRaw(gm, draftId) {
  const d = await gm('GET', `/drafts/${gid(draftId)}?format=raw`);
  const raw = String(d?.message?.raw ?? '');
  if (!raw || !/^[A-Za-z0-9_-]+=*$/.test(raw)) throw fail('not_found', 404);
  return { raw, threadId: d?.message?.threadId ?? null, hash: sha(raw) };
}
/** 휴지통 id 목록(최대 10쪽 5천 통). withMore면 { ids, more } */
async function trashIds(gm, { withMore = false } = {}) {
  const ids = [];
  let pageToken = null, more = false;
  for (let round = 0; round < 10; round++) {
    const res = await gm('GET', `/messages?${new URLSearchParams({ labelIds: 'TRASH', includeSpamTrash: 'true', maxResults: '500', ...(pageToken ? { pageToken } : {}) })}`);
    ids.push(...(res?.messages ?? []).map((m) => String(m.id)).filter((id) => /^[A-Za-z0-9_-]{1,200}$/.test(id)));
    if (!(pageToken = res?.nextPageToken ?? null)) break;
    if (round === 9) more = true;
  }
  return withMore ? { ids, more } : ids;
}

/** 변경분 받기(계정 하나) — since 없으면 지금 변경 번호만(primed), 기록 만료(404)·너무 많이 바뀜이면 reset */
async function syncOne(ws, account, since) {
  const gm = await gmailFor(ws, account);
  const profile = async (extra) => ({ historyId: String((await gm('GET', '/profile')).historyId ?? ''), ...extra });
  if (!/^\d{1,20}$/.test(String(since ?? ''))) return profile({ changed: [], gone: [], primed: true });
  const q = new URLSearchParams([['startHistoryId', String(since)], ['maxResults', '100'], ...['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved'].map((x) => ['historyTypes', x])]);
  let h;
  try { h = await gm('GET', `/history?${q}`); } catch (e) { if (e.code === 'not_found') return profile({ changed: [], gone: [], reset: true }); throw e; }
  const historyId = String(h?.historyId ?? since);
  if (h?.nextPageToken) return { historyId, changed: [], gone: [], reset: true };
  const { touched, gone } = historyChanges(h);
  for (const g of [...touched, ...gone]) cacheDrop(ws, account, g);
  if (touched.length > 30) return { historyId, changed: [], gone: [], reset: true };
  const missing = [];
  const changed = (await mapLimit(touched, 4, (id) => gm('GET', `/messages/${encodeURIComponent(id)}?${META}`).then((x) => { const e = envelope(x, account); cachePut(ws, account, e); return e; },
    (e) => { if (e.code === 'not_found') { missing.push(id); return null; } throw e; }))).filter(Boolean);
  return { historyId, changed, gone: [...gone, ...missing] };
}

/* ─── 동작 — 화면 계약 그대로. 인자는 라우트가 넘긴 요청 값(쿼리·본문) ─── */
export const MAIL_OPS = {
  async config() {
    const c = await googleClient();
    return { google: c ? { clientId: c.client_id, scopes: [SCOPE.mail] } : null };
  },
  async accounts(ws) {
    return { accounts: await listGoogleAccounts(ws) };
  },
  /** 목록 — 메일함 또는 검색어(q). page = 다음 쪽 토큰. known = 화면이 이미 가진 gid(머리를 다시 받지 않는다 — ids로 순서만) */
  async list(ws, { account, folder = 'inbox', page, q, known } = {}) {
    if (!VIEWS.includes(folder)) throw fail('input', 400);
    const gm = await gmailFor(ws, account);
    const search = typeof q === 'string' && q.trim() ? q.trim().slice(0, 300) : null;
    const more = typeof page === 'string' && page ? { pageToken: page.slice(0, 300) } : {};
    const have = new Set(Array.isArray(known) ? known.slice(0, 2000).map(String) : []);
    const meta = (id, extra) => {
      if (have.has(id)) return null;
      const hit = envCache.get(ck(ws, account, id));
      if (hit && !extra) return hit;
      return gm('GET', `/messages/${encodeURIComponent(id)}?${META}`).then((x) => { const e = { ...envelope(x, account), ...extra }; cachePut(ws, account, e); return e; },
        (e) => { if (e.code === 'rate_limited' || e.code === 'expired' || e.code === 'scope_needed') throw e; return null; }); // 지워진 메일 하나는 건너뛴다
    };
    if (folder === 'drafts' && !search) {
      const res = await gm('GET', `/drafts?${new URLSearchParams({ maxResults: String(PAGE), ...more })}`);
      const list = (res.drafts ?? []).filter((d) => d.message?.id);
      const items = await mapLimit(list, 5, (d) => meta(d.message.id, { draftId: d.id }));
      return { items: items.filter(Boolean), ids: list.map((d) => d.message.id), next: res.nextPageToken ?? null };
    }
    const res = await gm('GET', `/messages?${new URLSearchParams({ maxResults: String(PAGE), ...(search ? { q: search } : FOLDER_QUERY[folder]), ...more })}`);
    const ids = (res.messages ?? []).map((m) => m.id).filter((x) => /^[A-Za-z0-9_-]{1,200}$/.test(String(x)));
    const items = await mapLimit(ids, 5, (id) => meta(id));
    return { items: items.filter(Boolean), ids, next: res.nextPageToken ?? null };
  },
  /** 바뀐 것만 — accounts 최대 10개, 계정마다 결과·오류를 따로(한 계정의 만료가 다른 계정을 막지 않게) */
  async sync(ws, { accounts } = {}) {
    if (!Array.isArray(accounts) || !accounts.length || accounts.length > 10) throw fail('input', 400);
    const results = await mapLimit(accounts, 2, async (entry) => {
      const account = String(entry?.account ?? '');
      try { return { account, ...(await syncOne(ws, account, entry?.since)) }; } catch (e) {
        if (!(e instanceof GoogleError)) throw e;
        return { account, error: e.code, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) };
      }
    });
    return { results };
  },
  async read(ws, { account, id } = {}) {
    const g = gid(id);
    const gm = await gmailFor(ws, account);
    const msg = await gm('GET', `/messages/${g}?format=full`);
    const c = content(msg);
    // 본문 속 그림은 함께 받아 넣는다(합쳐 8MB까지)
    let budget = 8 * 1024 * 1024;
    const want = c.inline.filter((i) => i.data || (budget -= i.size) >= 0).slice(0, 40);
    const got = await mapLimit(want, 4, (i) => (i.data ? i : Promise.resolve().then(() => gm('GET', `/messages/${g}/attachments/${encodeURIComponent(attId(i.id))}`)).then((a) => ({ ...i, data: a.data }), () => null)));
    const images = Object.fromEntries(got.filter(Boolean).map((i) => [i.cid, i]));
    const { inline, ...rest } = c;
    return { ...envelope(msg, account), ...rest, html: inlineImages(c.html, images) };
  },
  /** 첨부 파일 — { buf, type, disposition } (라우트가 파일로 내려준다) */
  async attachment(ws, { account, id, att, name, type } = {}) {
    const gm = await gmailFor(ws, account);
    const a = await gm('GET', `/messages/${gid(id)}/attachments/${encodeURIComponent(attId(att))}`);
    const t = String(type ?? '');
    const view = VIEWABLE.test(t);
    return { buf: Buffer.from(String(a.data ?? ''), 'base64url'), type: view ? t : 'application/octet-stream', inline: view, name: String(name || 'file').slice(0, 200) };
  },
  /** 읽음·안 읽음·보관·받은편지함으로 — 라벨 UNREAD·INBOX만 바꾼다 */
  async flag(ws, { account, gid: g, patch } = {}) {
    const id = gid(g);
    if (!patch || typeof patch !== 'object') throw fail('input', 400);
    const add = [], remove = [];
    if (patch.unread === true) add.push('UNREAD'); else if (patch.unread === false) remove.push('UNREAD');
    if (patch.folder === 'inbox') add.push('INBOX');
    else if (['archive', 'sent', 'drafts'].includes(patch.folder)) remove.push('INBOX'); // 되돌리기(보관 취소)가 원래 메일함을 넘긴다 — 받은편지함 밖이면 INBOX만 뗀다
    else if (patch.folder !== undefined) throw fail('input', 400);
    if (!add.length && !remove.length) throw fail('input', 400);
    const gm = await gmailFor(ws, account);
    await gm('POST', `/messages/${id}/modify`, { body: { addLabelIds: add, removeLabelIds: remove }, retry: true });
    cacheDrop(ws, account, id);
    return { ok: true };
  },
  async star(ws, { account, gid: g, on } = {}) {
    const id = gid(g);
    if (typeof on !== 'boolean') throw fail('input', 400);
    const gm = await gmailFor(ws, account);
    await gm('POST', `/messages/${id}/modify`, { body: on ? { addLabelIds: ['STARRED'], removeLabelIds: [] } : { addLabelIds: [], removeLabelIds: ['STARRED'] }, retry: true });
    cacheDrop(ws, account, id);
    return { ok: true };
  },
  /** 휴지통으로 옮기기·꺼내기(Gmail trash/untrash) — 영구 삭제가 아니다(30일 뒤 Gmail이 지운다). 이미 없는 메일을 휴지통으로 = 성공 */
  async trash(ws, { account, gid: g, on } = {}) {
    const id = gid(g);
    if (typeof on !== 'boolean') throw fail('input', 400);
    const gm = await gmailFor(ws, account);
    try { await gm('POST', `/messages/${id}/${on ? 'trash' : 'untrash'}`, { retry: true }); } catch (e) { if (!(on && e.code === 'not_found')) throw e; }
    cacheDrop(ws, account, id);
    return { ok: true };
  },
  async trashCount(ws, { account } = {}) {
    const gm = await gmailFor(ws, account);
    return { total: Number((await gm('GET', '/labels/TRASH'))?.messagesTotal ?? 0) };
  },
  /**
   * 영구 삭제 — 되돌릴 수 없다. 화면 확인 창(confirm: 'purge') + 1회용 확인(confirmation)이 있어야 하고, Gmail 휴지통에 지금 있는 메일만 지운다.
   * 전권(mail.google.com) 범위가 없으면 아무것도 하지 않고 scope_needed. ids가 있으면 그 메일(1000통까지), 없으면 **확인 때 묶은 휴지통 목록**을
   * 지금 휴지통 목록(최대 10쪽 5천 통)과 겹친 것만 지운다(확인 뒤 들어온 메일·꺼낸 메일은 남는다). 확인은 지우기 직전에 쓴다.
   * keep = 화면에서 꺼냈지만 untrash가 아직 안 나간 메일(지우지 않는다).
   */
  async purge(ws, { account, ids, keep, confirm, confirmation } = {}) {
    if (confirm !== 'purge') throw fail('input', 400);
    const set = (v) => { if (!Array.isArray(v) || v.length > 1000) throw fail('input', 400); return new Set(v.map(gid)); };
    if (ids !== undefined && !(Array.isArray(ids) && ids.length)) throw fail('input', 400);
    const want = ids === undefined ? null : set(ids), skip = keep === undefined ? new Set() : set(keep);
    const gm = await gmailFor(ws, account, SCOPE.purge); // 범위 없으면 여기서 scope_needed — 확인을 쓰기 전에 멈춘다
    const pend = peekConfirm(ws, { confirmation });
    // 지금 휴지통 목록(지우기 대상 확인용) — 메일마다 묻지 않고 목록으로
    const inTrash = new Set(await trashIds(gm));
    const targets = want ? [...want] : (pend.op === 'purge' && Array.isArray(pend.bind?.trash) ? pend.bind.trash : []);
    const doomed = targets.filter((id) => !skip.has(id) && inTrash.has(id));
    // 사람이 확인한 바로 그 대상만 한 번 — 지우기 직전에 쓴다(위 준비가 실패하면 확인은 그대로)
    consumeConfirm(ws, 'purge', account, { ids, keep, confirmation }, { storedBind: true });
    let deleted = 0;
    for (let i = 0; i < doomed.length; i += 500) {
      const batch = doomed.slice(i, i + 500);
      try { await gm('POST', '/messages/batchDelete', { body: { ids: batch } }); } catch (e) { throw Object.assign(e, { deleted }); }
      deleted += batch.length;
      for (const id of batch) cacheDrop(ws, account, id);
    }
    return { deleted, ids: doomed, more: !want && !!pend.bind?.more };
  },
  /** 계정 추가·다시 연결 — 동의 주소. full=true면 영구 삭제 범위까지(휴지통 비우기에서 scope_needed를 받은 뒤) */
  async start(ws, { hint, full } = {}) {
    const { url } = await startGoogleConnect(ws, { scopes: [SCOPE.mail, ...(full === true ? [SCOPE.purge] : [])], hint: typeof hint === 'string' ? hint : null });
    return { url };
  },
  async disconnect(ws, { account } = {}) {
    const r = await disconnectGoogleAccount(ws, String(account ?? ''));
    for (const k of envCache.keys()) if (k.startsWith(`${ws}:${account}:`)) envCache.delete(k);
    return r;
  },
  /** 초안 만들기·고치기 — draftId가 있으면 그 초안을 바꾼다 */
  async draft(ws, body = {}) {
    const gm = await gmailFor(ws, body.account);
    const mime = buildMime(await messageOf(ws, gm, body));
    const meta = body.threadId ? { threadId: gid(body.threadId) } : {};
    const d = body.draftId
      ? await uploadMessage(ws, body.account, { method: 'PUT', path: `/drafts/${gid(body.draftId)}`, meta, wrapBody: (x) => ({ id: body.draftId, message: x }) }, mime)
      : await uploadMessage(ws, body.account, { method: 'POST', path: '/drafts', meta, wrapBody: (x) => ({ message: x }) }, mime);
    return { draftId: d.id, gid: d.message?.id ?? null };
  },
  /** 보내기(사람이 화면에서 누른 것만 — 라우트 가드 + 1회용 확인). 확인 때와 바이트가 같은 원문만 보낸다. 자동 재시도 없음 */
  async send(ws, body = {}) {
    if (!String(body.to ?? '').trim()) throw fail('input', 400);
    const address = await accountAddress(ws, body.account);
    if (!address) throw fail('not_found', 404);
    if (body.threadId) gid(body.threadId);
    if (body.draftId) gid(body.draftId);
    peekConfirm(ws, body); // 확인이 없으면 첨부를 받기 전에 바로 거절
    const gm = await gmailFor(ws, body.account);
    const mime = mimeOf(await messageOf(ws, gm, body)); // 검사·원문 첨부 받기를 확인 쓰기보다 먼저(검사 실패로 확인을 태우지 않게)
    rawSummary(mime, address); // 확인 때와 같은 거절 규칙
    consumeConfirm(ws, 'send', body.account, body, { bind: { raw: sha(mime) } }); // 확인 때 만든 원문과 한 바이트라도 다르면 mismatch
    const sent = await uploadMessage(ws, body.account, { method: 'POST', path: '/messages/send', meta: body.threadId ? { threadId: gid(body.threadId) } : {}, wrapBody: (x) => x }, mime);
    if (body.draftId) await gm('DELETE', `/drafts/${gid(body.draftId)}`).catch(() => {});
    return { id: sent?.id ?? null };
  },
  /**
   * 초안 그대로 보내기 — 초안 원문(raw)을 읽어 확인 때 묶은 해시와 같으면 **그 원문 바이트를 그대로** messages.send로 보내고(스레드 유지) 초안을 지운다.
   */
  async draftSend(ws, { account, draftId, confirmation } = {}) {
    gid(draftId);
    const address = await accountAddress(ws, account);
    if (!address) throw fail('not_found', 404);
    peekConfirm(ws, { confirmation });
    const gm = await gmailFor(ws, account);
    const d = await draftRaw(gm, draftId);
    const bytes = Buffer.from(d.raw, 'base64url');
    rawSummary(bytes, address);
    consumeConfirm(ws, 'draftSend', account, { draftId, confirmation }, { bind: { raw: d.hash } });
    const sent = await uploadMessage(ws, account, { method: 'POST', path: '/messages/send', meta: d.threadId && /^[A-Za-z0-9_-]{1,200}$/.test(d.threadId) ? { threadId: d.threadId } : {}, wrapBody: (x) => x }, bytes);
    await gm('DELETE', `/drafts/${gid(draftId)}`).catch(() => {}); // 보낸 뒤 초안 정리(실패해도 보낸 것은 그대로)
    return { id: sent?.id ?? null };
  },
  /**
   * 보내기·영구 삭제 확인 발급 — { op, account, ...그 op의 본문 }(send면 send와 같은 본문, draftSend면 draftId, purge면 ids?·keep?).
   * 반환 { nonce, op, account, digest, exp, mode: 'native'|'server', token?, title, body, count?, more? }.
   * send·draftSend의 확인 창 글은 **나갈 원문 바이트**에서 읽는다(rawSummary) — 받는 사람은 전부 한 줄에 한 명. 그 원문의 해시를 묶는다.
   * purge(ids 없음 = 휴지통 전체)는 지금 휴지통 id를 최대 5천 통 읽어 묶고 count(·more)를 준다(그 목록만 지운다).
   */
  async confirm(ws, body = {}, { lang = 'ko' } = {}) {
    const { op, account } = body;
    if (!CONFIRM_OPS.includes(op)) throw fail('input', 400);
    const address = await accountAddress(ws, account);
    if (!address) throw fail('not_found', 404);
    const en = lang === 'en';
    let title, text, bind = null, count, more = false;
    if (op === 'send') {
      if (!String(body.to ?? '').trim()) throw fail('input', 400);
      if (body.threadId) gid(body.threadId);
      if (body.draftId) gid(body.draftId);
      const gm = await gmailFor(ws, account);
      const mime = mimeOf(await messageOf(ws, gm, body)); // 보낼 때와 같은 길·같은 한도로 만든 바이트
      bind = { raw: sha(mime) };
      title = en ? 'Send this email?' : '이 메일을 보낼까요?';
      text = summaryText(rawSummary(mime, address), en, { kind: 'send', deletesDraft: !!body.draftId, account: address });
    } else if (op === 'draftSend') {
      gid(body.draftId);
      const gm = await gmailFor(ws, account);
      const d = await draftRaw(gm, body.draftId); // 초안이 없으면 not_found — 확인 창을 띄우지 않는다
      bind = { raw: d.hash };
      title = en ? 'Send this draft?' : '이 초안을 보낼까요?';
      text = summaryText(rawSummary(Buffer.from(d.raw, 'base64url'), address), en, { kind: 'draft', account: address });
    } else {
      if (body.ids !== undefined && !(Array.isArray(body.ids) && body.ids.length && body.ids.length <= 1000)) throw fail('input', 400);
      if (body.ids !== undefined) body.ids.forEach(gid);
      const gm = await gmailFor(ws, account, SCOPE.purge); // 전권이 없으면 확인 창 전에 scope_needed
      if (body.ids === undefined) {
        const r = await trashIds(gm, { withMore: true });
        bind = { trash: [...new Set(r.ids)].sort(), more: r.more };
        count = bind.trash.length; more = r.more;
      } else count = new Set(body.ids).size;
      title = en ? 'Permanently delete?' : '영구 삭제할까요?';
      const what = body.ids !== undefined ? (en ? `${count} email(s) in Trash` : `휴지통의 메일 ${count}통`)
        : more ? (en ? `Up to ${count} emails in Trash (there are more — empty again afterwards)` : `휴지통의 메일 최대 ${count}통(더 있습니다 — 끝나면 다시 비워 주세요)`)
          : (en ? `${count} email(s) in Trash (everything in Trash now)` : `휴지통의 메일 ${count}통(지금 휴지통 전체)`);
      text = `${address}\n${what}\n${en ? 'This cannot be undone.' : '되돌릴 수 없습니다.'}`;
    }
    if (text.length > 20_000) throw fail('too_many_recipients', 400); // 앱 확인 창이 자르지 않고 다 보일 수 있는 길이(mail_confirm.rs와 같은 상한)
    return { ...issueConfirm(ws, op, account, body, { title, text, bind, lang: en ? 'en' : 'ko' }), title, body: text, ...(count !== undefined ? { count, more } : {}) };
  },
  /** 확인 창 글(앱 Rust 전용 — native 확인 창이 웹뷰 글 대신 이것을 띄운다) */
  async confirmView(ws, { nonce } = {}) {
    return confirmView(ws, nonce);
  },
  async draftDelete(ws, { account, draftId } = {}) {
    const gm = await gmailFor(ws, account);
    try { await gm('DELETE', `/drafts/${gid(draftId)}`); } catch (e) { if (e.code !== 'not_found') throw e; }
    return { ok: true };
  },
};
export const MAIL_GET_OPS = new Set(['config', 'accounts', 'read', 'attachment', 'confirmView']);
export const MAIL_POST_OPS = new Set(['confirm', 'list', 'sync', 'flag', 'star', 'trash', 'trashCount', 'purge', 'start', 'disconnect', 'draft', 'send', 'draftSend', 'draftDelete']);
