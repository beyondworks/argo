// 메일 데이터 어댑터 — Lean Office core/mail.js의 op 이름·모양을 그대로 쓰고, 주소만 Argo 회사 아래로 옮겼다.
// 유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이 구현해줘.」
//
// ── 백엔드 계약서 ──────────────────────────────────────────────────────────────────────────────────────────────
// 주소: /api/companies/{ws}/email/{op}. 목록·검색·쓰기는 POST(JSON 본문 — 검색어가 주소·접근 기록에 남지 않게), read·attachment·config·accounts는 GET.
// 본문은 서버·DB에 저장하지 않고 볼 때 Gmail에서 읽는다(오피스와 같다). 토큰은 서버가 봉인해 두고 화면에는 주소·상태만 준다.
// 오류: HTTP 4xx/5xx + { error: '<코드>', retryAfter?: 초 }. 코드 — expired(다시 연결), rate_limited(429, retryAfter), not_configured(Google 앱 설정 없음),
//       scope_needed(영구 삭제 권한 필요), not_found(404 — 메일이 지워짐), server.
//
// 메일 한 통(목록·sync 항목) = {
//   id: '<account>.<gid>', gid, account, threadId, folder: 'inbox'|'sent'|'drafts'|'archive'|'trash'|'spam', labels: ['INBOX','SENT',...],
//   from(보낸 사람 이름), addr(보낸 사람 주소), to, subject, snippet, at(ISO), unread, starred, draftId?, hasAttach? }
//
// GET  config                     → { google: { clientId, scopes: [..] } | null }
// GET  accounts                   → { accounts: [{ id, provider: 'google', address, display_name, hosted_domain, status: 'ok'|'expired'|'scope_needed', features?: { mail, purge, calendar } }] }
//      scope_needed = 캘린더만 동의한 계정(#1236) — 화면은 「메일 권한 추가」로 다시 동의받는다
// POST list    { account, folder, q?, known?: [gid], page? }      → { items: [메일], ids: [gid](검색 순서), next: 토큰|null }
// POST sync    { accounts: [{ account, since: historyId|null }] } → { results: [{ account, historyId, changed: [메일], gone: [gid], reset?, primed?, error?, retryAfter? }] }
// GET  read    ?account&id(gid)   → { text, html|null, cc, to, messageId, references, inReplyTo, attachments: [{ id, name, size, type }] }
// GET  attachment ?account&id&att&name&type → 파일(blob)
// POST flag    { account, gid, patch: { unread?, folder?: 'inbox'|'archive' } }  → { ok }   (읽음·안 읽음·보관·받은편지함으로)
// POST star    { account, gid, on }                                     → { ok }
// POST trash   { account, gid, on }                                     → { ok }   (on=false = 휴지통에서 꺼내기, Gmail untrash)
// POST trashCount { account }                                           → { total }
// POST confirm { op: 'send'|'draftSend'|'purge', account, ...그 op 본문 } → { nonce, op, account, digest, exp, mode: 'native'|'server', token?, title, body, count?, more? }  (#1238, confirm.mjs)
//      send·draftSend·purge는 본문에 confirmation: { nonce, sig }(앱) | { nonce, token }(브라우저)이 없으면 confirm_required(403)
// POST purge   { account, confirm: 'purge', ids?: [gid], confirmation } → { deleted, ids: [gid], more }   (ids 없으면 휴지통 전체, 5천 통씩 — more면 confirm부터 다시)
// POST start   { hint?, full? }                                         → { url }   (Google 동의 화면 — 끝나면 서버 콜백이 계정을 저장한다)
// POST disconnect { account }                                           → { ok }   (Google 권한 철회까지)
// POST draft   { account, to, cc, subject, text, html, threadId?, inReplyTo?, references?, draftId?, attachments: [{ name, type, data(base64) }], carry? } → { draftId }
// POST send    (draft와 같은 모양)                                       → { id }   (draftId가 있으면 그 초안을 지우고 보낸다)
// POST draftSend   { account, draftId }                                  → { id }
// POST draftDelete { account, draftId }                                 → { ok }
// 부하: 메일 화면이 보이는 동안 30초마다 sync 1회(계정 수와 무관하게 요청 하나), 숨긴 탭은 0회. 받기 실패 계정만 2분 간격으로 다시 받는다(오피스 규칙).
// ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
import { sampleAccounts, sampleMails, sampleBody } from './sample.mjs';
import { tr } from './dict.mjs';

const base = (ws) => `/api/companies/${encodeURIComponent(ws)}/email`;

/** 서버 부르기 — 오류는 { code, status, retryAfter }를 단 Error */
async function call(ws, op, body, { query, blob = false } = {}) {
  const url = `${base(ws)}/${op}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const res = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  if (blob && res.ok) return res.blob();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = data.error ?? (res.status === 404 ? 'not_found' : res.status === 429 ? 'rate_limited' : 'server');
    // serverMessage = 서버가 쿠키 언어로 쓴 문구(#1238 confirm_*·too_many_recipients 등) — 화면은 confirmErrorText로 고른다
    throw Object.assign(new Error(code), { code, status: res.status, serverMessage: typeof data.message === 'string' ? data.message : '', retryAfter: data.retryAfter ?? (Number(res.headers.get('retry-after')) || undefined) });
  }
  return data;
}

/** 실제 서버 — 위 계약 그대로 */
export function serverClient(ws) {
  return {
    sample: false,
    config: () => call(ws, 'config'),
    accounts: () => call(ws, 'accounts').then((d) => d.accounts ?? []),
    list: (b) => call(ws, 'list', b),
    sync: (b) => call(ws, 'sync', b),
    read: (m) => call(ws, 'read', null, { query: { account: m.account, id: m.gid } }),
    attachment: (m, a) => call(ws, 'attachment', null, { query: { account: m.account, id: m.gid, att: a.id, name: a.name, type: a.type ?? '' }, blob: true }),
    flag: (m, patch) => call(ws, 'flag', { account: m.account, gid: m.gid, patch }),
    star: (m, on) => call(ws, 'star', { account: m.account, gid: m.gid, on }),
    trash: (m, on) => call(ws, 'trash', { account: m.account, gid: m.gid, on }),
    trashCount: (account) => call(ws, 'trashCount', { account }).then((d) => d.total),
    askConfirm: (op, account, body) => call(ws, 'confirm', { ...body, op, account }),
    purge: (account, ids, confirmation) => call(ws, 'purge', { account, confirm: 'purge', ...(ids ? { ids } : {}), ...(confirmation ? { confirmation } : {}) }),
    start: (hint, { full = false } = {}) => call(ws, 'start', { ...(hint ? { hint } : {}), ...(full ? { full: true } : {}) }), // full = 영구 삭제 전권(#1236 scope_needed)
    disconnect: (account) => call(ws, 'disconnect', { account }),
    draft: (msg) => call(ws, 'draft', msg),
    send: (msg, confirmation) => call(ws, 'send', { ...msg, ...(confirmation ? { confirmation } : {}) }),
    draftSend: (m, confirmation) => call(ws, 'draftSend', { account: m.account, draftId: m.draftId, ...(confirmation ? { confirmation } : {}) }),
    draftDelete: (m) => call(ws, 'draftDelete', { account: m.account, draftId: m.draftId }),
  };
}

/** 샘플(?sample=1) — 같은 흐름을 이 탭 메모리에서만 돈다(보내기·초안·휴지통이 서버에 가지 않는다). 화면은 위에 「샘플」을 단다 */
export function sampleClient(lang = 'ko') {
  let accounts = sampleAccounts();
  let mails = sampleMails(lang);
  const find = (m) => mails.find((x) => x.id === m.id);
  const patchMail = (m, p) => { mails = mails.map((x) => (x.id === m.id ? { ...x, ...p } : x)); };
  const id = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ok = async () => ({ ok: true });
  const asMail = (msg, folder) => {
    const gid = id(folder[0]);
    return { id: `${msg.account}.${gid}`, gid, account: msg.account, threadId: msg.threadId ?? gid, folder, labels: [folder === 'sent' ? 'SENT' : 'DRAFT'],
      from: tr(lang, 'email.me'), addr: accounts.find((a) => a.id === msg.account)?.address ?? '', to: msg.to ?? '', subject: msg.subject ?? '',
      snippet: String(msg.text ?? '').replace(/\s+/g, ' ').slice(0, 120), at: new Date().toISOString(), unread: false, starred: false,
      ...(folder === 'drafts' ? { draftId: msg.draftId ?? gid } : {}), _body: { text: msg.text ?? '', html: null } };
  };
  return {
    sample: true,
    config: async () => ({ google: { clientId: 'sample', scopes: [] } }),
    accounts: async () => accounts,
    list: async ({ account, folder, q }) => {
      const mine = mails.filter((m) => m.account === account);
      const words = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const hit = (m) => words.every((w) => `${m.from} ${m.addr} ${m.to} ${m.subject} ${m.snippet}`.toLowerCase().includes(w));
      const items = q ? mine.filter((m) => m.folder !== 'trash' && hit(m)) : mine.filter((m) => (folder === 'sent' ? m.labels?.includes('SENT') : m.folder === folder));
      return { items, ids: items.map((m) => m.gid), next: null };
    },
    sync: async ({ accounts: list }) => ({ results: list.map((a) => ({ account: a.account, historyId: '1', changed: [], gone: [] })) }),
    read: async (m) => { const x = find(m) ?? m; return sampleBody(x, lang); },
    attachment: async (m, a) => new Blob([`${a.name}`], { type: 'text/plain' }),
    flag: async (m, patch) => { patchMail(m, patch); return { ok: true }; },
    star: async (m, on) => { patchMail(m, { starred: on }); return { ok: true }; },
    trash: async (m, on) => { patchMail(m, on ? { folder: 'trash', trashedFrom: m.folder } : { folder: m.trashedFrom ?? 'inbox' }); return { ok: true }; },
    askConfirm: async () => ({ mode: 'local' }), // 샘플 — 서버 확인 없이 화면 문구로만 묻는다
    trashCount: async (account) => mails.filter((m) => m.account === account && m.folder === 'trash').length,
    purge: async (account, ids) => {
      const gone = mails.filter((m) => m.account === account && m.folder === 'trash' && (!ids || ids.includes(m.gid)));
      mails = mails.filter((m) => !gone.includes(m));
      return { deleted: gone.length, ids: gone.map((m) => m.gid), more: false };
    },
    start: async () => ({ url: null }),
    disconnect: async (account) => { accounts = accounts.filter((a) => a.id !== account); mails = mails.filter((m) => m.account !== account); return { ok: true }; },
    draft: async (msg) => {
      const old = msg.draftId && mails.find((m) => m.draftId === msg.draftId);
      const mm = asMail({ ...msg, draftId: msg.draftId ?? undefined }, 'drafts');
      mails = [...mails.filter((m) => m !== old), old ? { ...mm, draftId: old.draftId, id: old.id, gid: old.gid } : mm];
      return { draftId: old ? old.draftId : mm.draftId };
    },
    send: async (msg) => { mails = [...mails.filter((m) => !msg.draftId || m.draftId !== msg.draftId), asMail(msg, 'sent')]; return { id: 'sample' }; },
    draftSend: async (m) => { patchMail(m, { folder: 'sent', labels: ['SENT'], draftId: undefined, at: new Date().toISOString() }); return { id: 'sample' }; },
    draftDelete: async (m) => { mails = mails.filter((x) => x.id !== m.id); return ok(); },
  };
}

/** 파일 → { name, type, data(base64) } */
export const fileToPart = (f) => new Promise((done, no) => {
  const r = new FileReader();
  r.onload = () => done({ name: f.name, type: f.type, data: String(r.result).split(',')[1] ?? '' });
  r.onerror = () => no(r.error);
  r.readAsDataURL(f);
});
