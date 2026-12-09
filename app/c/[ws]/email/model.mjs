// 메일 규칙(순수 함수) — Lean Office src/pages/mail-model.js·mail-bulk.js(origin/main 27ee646)를 그대로 옮기고, 스레드 묶기·메일함 개수를 더했다.
// 유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이 구현해줘.」
// 화면(page.jsx)·데이터(api.mjs)가 쓰고, test/email-model.test.mjs가 잠근다. 사전(dict.mjs)만 들여온다(node 시험에서 그대로 읽힌다).
import { tr } from './dict.mjs';

export const VIEWS = ['inbox', 'unread', 'starred', 'drafts', 'sent', 'archive', 'trash']; // 왼쪽 메일함 순서 — 안 읽음·별표는 보기(메일은 제자리 메일함을 그대로 갖는다)
export const ATTACH_CAP = 3 * 1024 * 1024; // 메일에 바로 싣는 첨부 합계(오피스와 같은 한도)
export const PAGE_ROWS = 60;               // 목록에 한 번에 그리는 줄
export const SYNC_MS = 30_000;             // 메일 화면이 보이는 동안 바뀐 것 받기 간격(오피스 SYNC_MAIL_MS)

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const uniq = (list) => list.filter((x, i) => list.findIndex((y) => same(x, y)) === i);

/** 보기에 드는가 — 스팸은 어디에도 없다. 휴지통 메일은 휴지통에만. 안 읽음 = 받은편지함의 안 읽은 메일, 별표 = 별표한 메일(초안 제외), 보낸편지함 = SENT 라벨(라벨을 모르면 메일함) */
export function inView(m, view, pick = 'all') {
  if (!m || m.folder === 'spam' || (pick !== 'all' && m.account !== pick)) return false;
  if (view === 'trash' || m.folder === 'trash') return view === 'trash' && m.folder === 'trash';
  if (view === 'unread') return m.folder === 'inbox' && !!m.unread;
  if (view === 'starred') return !!m.starred && m.folder !== 'drafts';
  if (view === 'sent' && m.labels) return m.labels.includes('SENT');
  return m.folder === view;
}

export const byDate = (a, b) => Date.parse(b.at) - Date.parse(a.at);

/** 메일함 옆 숫자 — 받은편지함·안 읽음·보낸·보관은 안 읽은 수, 임시 보관함·별표는 전체 수, 휴지통은 숫자 없음(오피스와 같다) */
export function folderCounts(mails, pick = 'all') {
  const out = {};
  for (const v of VIEWS) out[v] = v === 'trash' ? 0 : mails.filter((m) => inView(m, v, pick) && (v === 'drafts' || v === 'starred' ? true : m.unread)).length;
  return out;
}

/** 이 기기에 있는 메일에서 바로 찾기 — 보낸 사람·주소·받는 사람·제목·요약에 낱말이 모두 든 것. 검색식(from: · "…" · -)은 서버만 안다 → 빈 목록 */
export function localSearch(mails, q) {
  const text = String(q ?? '').trim().toLowerCase();
  if (!text || /[:"(){}]|(^|\s)-\S|\bOR\b/.test(String(q))) return [];
  const words = text.split(/\s+/);
  return mails.filter((m) => {
    if (m.folder === 'trash' || m.folder === 'spam') return false;
    const hay = `${m.from ?? ''} ${m.addr ?? ''} ${m.to ?? ''} ${m.subject ?? ''} ${m.snippet ?? m.body?.[0] ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).map((m) => m.id);
}

/** 스레드 — 같은 계정·같은 threadId의 메일을 시간순(오래된 것 위)으로. threadId가 없으면 그 메일 하나 */
export function threadOf(mails, m) {
  if (!m) return [];
  if (!m.threadId) return [m];
  return mails.filter((x) => x.account === m.account && x.threadId === m.threadId && x.folder !== 'trash').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** 목록 한 쪽을 받은 뒤 합치기 — 받은 메일은 새 값으로(이 기기 칸은 남긴다), 보내는 중(busy)인 메일은 이 기기 값을 지킨다.
 *  append(더 보기·검색)가 아니면, 이번에 받은 계정(done)의 이 보기 메일 중 새 목록에 없는 것은 뺀다(다른 기기에서 보관·지움) */
export function mergeList(cache, fresh, { view = null, done = new Set(), busy = () => false, append = false } = {}) {
  const local = new Map(cache.map((m) => [m.id, m]));
  const keepLocal = (m, old) => ({ ...m, unread: old.unread, folder: old.folder, starred: old.starred ?? m.starred });
  const got = fresh.map((m) => { const old = local.get(m.id); return old ? (busy(m.id) ? keepLocal({ ...old, ...m }, old) : { ...old, ...m }) : m; });
  const ids = new Set(got.map((m) => m.id));
  const stale = (m) => !append && view && done.has(m.account) && inView(m, view) && !busy(m.id);
  return [...cache.filter((m) => !ids.has(m.id) && !stale(m)), ...got.filter((m) => m.folder !== 'spam')];
}

/* ── 주소·제목 ── */
export const parseAddrs = (s) => (String(s ?? '').match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+/g) ?? []).map((x) => x.replace(/^mailto:/i, ''));
export const replySubject = (s) => (/^\s*re\s*:/i.test(s ?? '') ? String(s) : `Re: ${s ?? ''}`.trim());
export const forwardSubject = (s) => (/^\s*(fwd?|fw)\s*:/i.test(s ?? '') ? String(s) : `Fwd: ${s ?? ''}`.trim());
/** 답장 받는 사람 — 보통은 보낸 사람. 내가 보낸 메일에 답장하면 원래 받는 사람에게(Gmail과 같다) */
export function replyTo(mail, me) {
  if (me && same(mail.addr, me)) return uniq(parseAddrs(mail.to).filter((a) => !same(a, me))).join(', ') || mail.addr;
  return mail.addr ?? '';
}
/** 전체 회신 — 받는 사람: 보낸 사람, 참조: 원래 받는 사람·참조에서 보낸 사람과 나를 뺀 나머지 */
export function replyAll(mail, cc, me) {
  const mine = me && same(mail.addr, me);
  const to = mine ? uniq(parseAddrs(mail.to).filter((a) => !same(a, me))) : [mail.addr].filter(Boolean);
  const rest = uniq([...(mine ? [] : parseAddrs(mail.to)), ...parseAddrs(cc)]).filter((a) => !same(a, me) && !to.some((x) => same(x, a)));
  return { to: to.join(', '), cc: rest.join(', ') };
}

/* ── 날짜 ── */
/** 정확한 날짜(한국 시각) — '2026년 10월 4일 (토) 오후 3:04' / 'Sat, Oct 4, 2026, 3:04 PM' */
export function fmtExact(iso, lang = 'ko') {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  const wd = tr(lang, 'email.weekdays').split(',')[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)];
  return tr(lang, 'email.dateFmt', { y: p.year, m: p.month, mon: tr(lang, 'email.months').split(',')[p.month - 1], d: p.day, wd, ap: tr(lang, 'email.ampm').split(',')[h < 12 ? 0 : 1], h: h % 12 || 12, mi: p.minute });
}
/** 목록 시각 — 오늘이면 '오후 3:04', 올해면 '10월 4일', 그 전이면 '2025. 10. 4.' (Gmail 목록과 같은 규칙) */
export function fmtShort(iso, lang = 'ko', now = Date.now()) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const loc = lang === 'en' ? 'en-US' : 'ko-KR';
  const day = (x) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(x);
  if (day(d) === day(new Date(now))) return new Intl.DateTimeFormat(loc, { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' }).format(d);
  const sameYear = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric' }).format(d) === new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric' }).format(new Date(now));
  return new Intl.DateTimeFormat(loc, sameYear ? { timeZone: 'Asia/Seoul', month: 'short', day: 'numeric' } : { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric' }).format(d);
}

/* ── 본문 ── */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, e) => (e[0] === '#' && e !== '#39' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m));
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** HTML → 글자 본문. 문단·줄바꿈·목록(- / 1.)·링크(글자 (주소))를 살리고 나머지 태그는 걷는다 */
export function htmlToText(html) {
  let s = String(html ?? '');
  s = s.replace(/<(head|style|script|title)[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner) => { let n = 0; return `\n${inner.replace(/<li[^>]*>/gi, () => `\n${++n}. `)}\n\n`; });
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, q, href, inner) => {
    const label = decode(inner.replace(/<[^>]+>/g, '')).trim(), url = decode(href).trim();
    return !label || label === url || (/^mailto:/i.test(url) && label === url.slice(7)) ? (label || url) : `${label} (${url})`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|blockquote|tr|table|ul|ol)>/gi, '\n\n').replace(/<\/li>/gi, '');
  s = decode(s.replace(/<[^>]+>/g, ''));
  return s.split('\n').map((l) => l.replace(/[ \t ]+$/g, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const count = (s, c) => s.split(c).length - 1;
const trimUrl = (u) => {
  for (;;) {
    if (/[.,!?;:'"’”]$/.test(u)) u = u.slice(0, -1);
    else if (u.endsWith(')') && count(u, '(') < count(u, ')')) u = u.slice(0, -1);
    else if (u.endsWith(']') && count(u, '[') < count(u, ']')) u = u.slice(0, -1);
    else return u;
  }
};
/** 글자 본문 → 조각(글자 | 주소). http(s)만 주소로. 화면은 주소 조각만 <a>로 그린다(HTML을 끼워 넣지 않는다) */
export function linkify(text) {
  const out = [], s = String(text ?? '');
  let last = 0;
  for (const m of s.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    const url = trimUrl(m[0]);
    if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) });
    out.push({ t: 'url', v: url });
    last = m.index + url.length;
  }
  if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
  return out;
}
export const sourceText = (c, mail) => (c?.text?.trim() ? c.text : c?.html ? htmlToText(c.html) : mail?.snippet ?? (mail?.body ?? []).join('\n\n'));
const who = (mail) => (mail.from && !same(mail.from, mail.addr) ? `${mail.from} <${mail.addr}>` : mail.addr ?? mail.from ?? '');
const quoteHtml = (head, text) => `<div class="gmail_quote"><p>${escapeHtml(head)}</p><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${escapeHtml(text).replace(/\n/g, '<br>')}</blockquote></div>`;
/** 답장 인용 — '<날짜> <보낸 사람> 님이 작성:' + 원문 */
export function quoteBlock(mail, c, lang = 'ko') {
  const head = tr(lang, 'email.wrote', { date: fmtExact(mail.at, lang), who: who(mail) });
  const body = sourceText(c, mail);
  return { text: `${head}\n${body.split('\n').map((l) => `> ${l}`).join('\n')}`, html: quoteHtml(head, body) };
}
/** 전달 — 원래 메일의 머리(보낸 사람·날짜·제목·받는 사람·참조)와 원문 */
export function forwardBlock(mail, c, lang = 'ko') {
  const head = [tr(lang, 'email.fwdHead'), `${tr(lang, 'email.from')}: ${who(mail)}`, `${tr(lang, 'email.dateLabel')}: ${fmtExact(mail.at, lang)}`, `${tr(lang, 'email.subject')}: ${mail.subject ?? ''}`,
    mail.to && `${tr(lang, 'email.to')}: ${mail.to}`, c?.cc && `${tr(lang, 'email.cc')}: ${c.cc}`].filter(Boolean);
  const body = sourceText(c, mail);
  return { text: `${head.join('\n')}\n\n${body}`, html: `<div class="gmail_quote"><p>${head.map(escapeHtml).join('<br>')}</p><div>${escapeHtml(body).replace(/\n/g, '<br>')}</div></div>` };
}
/** 보낼 본문 = 쓴 글 + 인용(답장·전달) — 글자·HTML 두 갈래 */
export function composeBody({ text = '', quote = null }) {
  const html = text ? `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>` : '';
  return { text: [text, quote?.text].filter((x) => x && x.trim()).join('\n\n'), html: [html, quote?.html].filter(Boolean).join('') };
}
/** 합계 cap 안에 드는 것만 메일에 싣는다 — 작은 파일부터 채운다. 나머지(over)는 화면이 빼라고 알린다 */
export function splitAttachments(files, cap = ATTACH_CAP) {
  const order = files.map((f, i) => ({ f, i })).sort((a, b) => a.f.size - b.f.size || a.i - b.i);
  const keep = new Set();
  let sum = 0;
  for (const { f, i } of order) if (sum + f.size <= cap) { sum += f.size; keep.add(i); }
  return { attach: files.filter((_, i) => keep.has(i)), over: files.filter((_, i) => !keep.has(i)) };
}
/** 빈 메일인가(받는 사람·참조·제목·본문·첨부 모두 없음) — 빈 메일은 임시 보관함에 저장하지 않는다 */
export const isBlank = (d) => !String(d?.to ?? '').trim() && !String(d?.cc ?? '').trim() && !String(d?.subject ?? '').trim() && !String(d?.text ?? '').trim() && !(d?.files ?? 0);

/** 보낸 사람 아바타 — 이름(없으면 주소) 첫 글자와 주소별 색 번호(0~5) */
export function avatarOf(name, addr) {
  const base = String(name || addr || '?').trim().replace(/^["'(<]+/, '');
  const letter = (base[0] ?? '?').toUpperCase();
  let h = 0;
  for (const ch of String(addr || base).toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { letter, tone: h % 6 };
}
export const domainOf = (addr) => String(addr ?? '').split('@')[1] ?? '';
export const fmtBytes = (n) => (!Number.isFinite(Number(n)) ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** 일괄 선택 — 선택 막대 동작마다 실제로 바뀔 메일(오피스 mail-bulk.js와 같다). 휴지통 메일함은 꺼내기·영구 삭제만 */
export function bulkTargets(list, view) {
  if (view === 'trash') return { read: [], unread: [], star: [], unstar: [], archive: [], trash: [], restore: list.filter((m) => m.folder === 'trash') };
  const mail = list.filter((m) => m.folder !== 'drafts');
  const allStarred = mail.length > 0 && mail.every((m) => m.starred);
  return {
    read: list.filter((m) => m.unread),
    unread: list.every((m) => !m.unread) ? list : [],
    star: allStarred ? [] : mail.filter((m) => !m.starred),
    unstar: allStarred ? mail : [],
    archive: view === 'archive' ? [] : mail.filter((m) => m.folder !== 'archive'),
    trash: mail,
    restore: [],
  };
}
/** 휴지통에서 꺼낼 곳 — 이 기기에서 지운 메일은 지우기 전 메일함, 그 밖에는 Gmail 라벨(임시 보관함 > 받은편지함 > 보낸편지함 > 보관함) */
export function restoredFolder(m) {
  const l = m.labels ?? [];
  return m.trashedFrom ?? (l.includes('DRAFT') ? 'drafts' : l.includes('INBOX') ? 'inbox' : l.includes('SENT') ? 'sent' : 'archive');
}
/** 체크박스 고르기 — shift면 마지막으로 누른 줄(anchor)부터 여기까지 */
export function pickKeys(sel, key, { keys, anchor = null, shift = false }) {
  const next = new Set(sel);
  if (shift && anchor && keys.includes(anchor)) {
    const [a, b] = [keys.indexOf(anchor), keys.indexOf(key)].sort((x, y) => x - y);
    const on = !sel.has(key);
    for (const k of keys.slice(a, b + 1)) { if (on) next.add(k); else next.delete(k); }
    return next;
  }
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}
export const pickState = (sel, keys) => (!keys.length || !keys.some((k) => sel.has(k)) ? 'none' : keys.every((k) => sel.has(k)) ? 'all' : 'some');

/* ── 메일 HTML 틀 — 오피스 core/mail.js cleanMailHtml·mailDoc 그대로(스크립트 없음 sandbox, 그림·글꼴 외 연결 차단 CSP) ── */
const DROP = 'script,meta,base,link,object,embed,iframe,frame,frameset,form,portal';
export function cleanMailHtml(html, parse = (h) => new DOMParser().parseFromString(h, 'text/html')) {
  const doc = parse(String(html ?? ''));
  doc.querySelectorAll(DROP).forEach((e) => e.remove());
  doc.querySelectorAll('[href]').forEach((a) => { if (!/^(https?:|mailto:|tel:|#)/i.test(a.getAttribute('href').trim())) a.removeAttribute('href'); });
  doc.querySelectorAll('*').forEach((el) => { for (const at of [...el.attributes]) if (/^on/i.test(at.name)) el.removeAttribute(at.name); });
  return [...doc.head.querySelectorAll('style')].map((s) => s.outerHTML).join('') + doc.body.innerHTML;
}
/** 원격 그림은 기본으로 막는다(에이미 mail-held와 같다) — images:true(사람이 「그림 보기」를 누른 메일)만 https 그림을 받는다. 스크립트는 언제나 막는다.
 *  본문 속 그림(cid)은 서버가 data:로 바꿔 넣는다 */
export function mailDoc(html, { paper = '#fbfbfa', parse, images = false } = {}) {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:${images ? ' https:' : ''}; font-src data:${images ? ' https:' : ''}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">
<style>body{margin:0;padding:14px 16px;font:14px/1.6 -apple-system,'Pretendard Variable',sans-serif;color:#1d1d1f;background:${paper};word-break:keep-all;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${cleanMailHtml(html, parse)}</body></html>`;
}
/** 틀 sandbox — 스크립트는 끝까지 막고, 링크는 새 탭으로(오피스 mail-frame.js 웹 값) */
/** 원격 그림이 든 메일인가 — 「그림 보기」 안내를 띄울지 */
export const hasRemoteImages = (html) => /<img\b[^>]*\bsrc\s*=\s*["']?https?:/i.test(String(html ?? '')) || /url\(\s*["']?https?:/i.test(String(html ?? ''));
export const MAIL_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox allow-downloads';
