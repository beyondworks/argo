// 1:1 대화 인용(옛 빨간펜) — 화면이 답변 글에서 고른 부분(quotes)을 서버가 검사하고, 러너에 넘길 지시문을 서버에서 만든다.
// 모든 러너가 같은 입력을 받게 한다(유건 2026-12-08 「하이라이트 하면 '인용' 버튼 뜨면서 … 한 번에 인용 보낼 수 있도록」).
// 지시문 모양은 화면이 지금 합치는 글(app/c/[ws]/crew/[slug]/page.jsx quotesBlock)과 바이트 동일하다 — 옛 화면이 합쳐 보낸 글과
// 새 화면이 quotes로 보낸 글이 스레드·맥락·동기화 dedup(sync.mjs mergeThread의 ts|who|text)에서 같은 글이 된다.
// 순수 모듈 — fs·next 의존 없음. 행동은 test/chat-quotes.test.mjs가 잠근다.

export const QUOTES_MAX = 20;
export const QUOTE_TEXT_MAX = 4000;
export const QUOTE_NOTE_MAX = 1000;

// 화면 사전 chat.quote.msgHead(app/i18n.jsx)와 같은 문구 — 회사 언어로 고른다
export const QUOTE_HEAD = { ko: '아래 인용한 부분에 대해:', en: 'About the quoted parts below:' };

const ITEM_KEYS = new Set(['text', 'note', 'fromMsgTs']);
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** 요청 본문의 quotes 검사. 반환: { ok: true, quotes } | { ok: false, code }(code는 app/apimsg.mjs 사전 코드).
    규칙: 배열 1~20개, 항목은 { text, note?, fromMsgTs? }만(그 밖의 키는 거절),
    text = 공백만이 아닌 문자열 ≤4000자, note = 문자열 ≤1000자(앞뒤 공백을 자르고 비면 뺀다) 또는 null,
    fromMsgTs = 스레드 줄의 ts와 같은 형(0 이상 안전 정수, Date.now() 값) 또는 null.
    text는 고치지 않는다(지시문이 화면이 고른 그대로 인용한다). 길이는 JS 문자열 길이(UTF-16 단위)로 잰다. */
export function parseQuotes(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, code: 'chat_quotes_invalid' };
  if (raw.length > QUOTES_MAX) return { ok: false, code: 'chat_quotes_too_many' };
  const quotes = [];
  for (const it of raw) {
    if (!isPlain(it)) return { ok: false, code: 'chat_quotes_invalid' };
    for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) return { ok: false, code: 'chat_quotes_invalid' };
    const { text, note, fromMsgTs } = it;
    if (typeof text !== 'string' || !text.trim()) return { ok: false, code: 'chat_quotes_invalid' };
    if (text.length > QUOTE_TEXT_MAX) return { ok: false, code: 'chat_quote_too_long' };
    if (note !== undefined && note !== null && typeof note !== 'string') return { ok: false, code: 'chat_quotes_invalid' };
    if (typeof note === 'string' && note.length > QUOTE_NOTE_MAX) return { ok: false, code: 'chat_quote_too_long' };
    if (fromMsgTs !== undefined && fromMsgTs !== null && !(Number.isSafeInteger(fromMsgTs) && fromMsgTs >= 0)) return { ok: false, code: 'chat_quotes_invalid' };
    const n = typeof note === 'string' ? note.trim() : '';
    quotes.push({ text, ...(n ? { note: n } : {}), ...(fromMsgTs != null ? { fromMsgTs } : {}) });
  }
  return { ok: true, quotes };
}

/** 인용 머리 — 화면 quotesBlock과 같은 모양: 머리말 + 빈 줄 + `N. > 인용` (+ `\n   → 코멘트`), 항목 사이 빈 줄. */
export function quotesBlock(quotes, lang) {
  const head = lang === 'en' ? QUOTE_HEAD.en : QUOTE_HEAD.ko;
  const body = quotes.map((q, j) => `${j + 1}. > ${q.text}${q.note ? `\n   → ${q.note}` : ''}`).join('\n\n');
  return `${head}\n\n${body}`;
}

/** 지시문 만들기 — 인용 머리 + 빈 줄 + 사용자가 입력창에 쓴 글(없으면 머리만).
    message가 이미 같은 인용 머리로 시작하면(옛 화면처럼 합쳐 보내면서 quotes도 함께 보낸 경우) 머리를 한 번만 넣는다.
    화면 언어와 회사 언어가 다를 수 있어 두 언어 머리를 모두 확인한다. 반환: { prompt, typed }(typed = 머리를 뺀 사용자 글). */
export function composeQuoted(message, quotes, lang) {
  const raw = typeof message === 'string' ? message.trimStart() : '';
  let typed = raw.trim();
  for (const l of ['ko', 'en']) {
    const b = quotesBlock(quotes, l);
    // 머리 뒤가 비었거나 빈 줄로 이어지면 같은 머리다. 인용 끝 공백이 잘려 온 글(trim)도 같은 머리로 본다.
    const rest = raw.startsWith(b) ? raw.slice(b.length) : null;
    if (rest !== null && (!rest.trim() || rest.startsWith('\n\n'))) { typed = rest.trim(); break; }
    if (raw.trimEnd() === b.trimEnd()) { typed = ''; break; }
  }
  const block = quotesBlock(quotes, lang);
  return { prompt: typed ? `${block}\n\n${typed}` : block, typed };
}
