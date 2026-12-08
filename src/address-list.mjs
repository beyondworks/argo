// RFC 5322 §3.4 주소 목록 파서(엄격) — 메일 보내기 확인 창에 「실제로 받는 주소」만 보이려고 쓴다(2026-12-09, 받는 사람 표시 두 번째 지적 뒤 정규식 대신 표준 문법으로).
// 지원: address-list = address *("," address), address = mailbox / group, mailbox = name-addr / addr-spec,
//   name-addr = [display-name] angle-addr, group = display-name ":" [mailbox-list] ";", display-name = phrase(atom·quoted-string),
//   addr-spec = local-part "@" domain(dot-atom·quoted-string / dot-atom·domain-literal), CFWS(공백·접힌 줄·중첩 괄호 주석).
// 받지 않는 것(엄격 — 실패로 돌려준다): obs- 문법(라우팅 @a,@b:·점 앞뒤 공백 등), 빈 주소 칸(", ,"), 닫히지 않은 따옴표·괄호·꺾쇠, 8비트 글자가 섞인 atom.
// 인코딩 단어(=?UTF-8?B?…?=)는 풀지 않는다 — 풀면 표시 이름 안의 글이 주소 문법으로 바뀔 수 있다. 표시 이름은 어차피 확인 창에 쓰지 않는다.
// 반환: { ok: true, mailboxes: [{ name, address, group }] } | { ok: false, error }

const ATEXT = /[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]/;
const MAX_LEN = 20_000;

/** 글자 → 토큰: atom(점 포함 dot-atom 조각은 파서가 이어 붙인다)·quoted·dliteral·특수 문자. 주석과 공백은 버린다 */
function lex(input, { allow8bit = false } = {}) {
  const s = String(input ?? '');
  if (s.length > MAX_LEN) return { error: 'too_long' };
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c === '(') { // 주석 — 중첩·이스케이프
      let depth = 0;
      for (; i < s.length; i++) {
        if (s[i] === '\\') { i++; continue; }
        if (s[i] === '(') depth++;
        else if (s[i] === ')' && --depth === 0) { i++; break; }
      }
      if (depth !== 0) return { error: 'comment' };
      continue;
    }
    if (c === '"') {
      let v = '';
      let j = i + 1, closed = false;
      for (; j < s.length; j++) {
        if (s[j] === '\\') { if (j + 1 >= s.length) break; v += s[++j]; continue; }
        if (s[j] === '"') { closed = true; break; }
        if (s[j] === '\r' || s[j] === '\n') continue; // 접힌 줄
        v += s[j];
      }
      if (!closed) return { error: 'quote' };
      out.push({ t: 'q', v });
      i = j + 1;
      continue;
    }
    if (c === '[') {
      const j = s.indexOf(']', i + 1);
      if (j < 0) return { error: 'literal' };
      const v = s.slice(i + 1, j);
      if (/[[\]\\]/.test(v)) return { error: 'literal' };
      out.push({ t: 'lit', v });
      i = j + 1;
      continue;
    }
    if ('<>@,:;.'.includes(c)) { out.push({ t: c }); i++; continue; }
    const at = (ch) => ATEXT.test(ch) || (allow8bit && ch > '\u007f' && !/[\p{Cc}\p{Cf}\p{Z}]/u.test(ch));
    if (at(c)) {
      let j = i;
      while (j < s.length && at(s[j])) j++;
      out.push({ t: 'a', v: s.slice(i, j) });
      i = j;
      continue;
    }
    return { error: 'char' }; // 8비트·제어 글자·짝 없는 ')' 등
  }
  return { tokens: out };
}

/** RFC 5322 주소 목록을 읽는다 */
/** opts.allow8bit — 화면 입력 전용: 표시 이름의 한글 등 8비트 글자를 atom으로 읽는다(주소 자체는 호출부가 ASCII 점 원자로 다시 검사한다) */
export function parseAddressList(input, opts = {}) {
  const lx = lex(input, opts);
  if (lx.error) return { ok: false, error: lx.error };
  const tk = lx.tokens;
  let p = 0;
  const peek = (k = 0) => tk[p + k];
  const is = (t, k = 0) => peek(k)?.t === t;
  const fail = (error) => { throw Object.assign(new Error(error), { parse: true }); };
  const word = () => { const x = peek(); if (x && (x.t === 'a' || x.t === 'q')) { p++; return x; } return null; };
  // dot-atom 또는 quoted-string(local-part)
  const localPart = () => {
    if (is('q')) {
      const v = tk[p++].v;
      // 점 원자로 쓸 수 있는 글이면 따옴표를 벗긴다(같은 주소), 아니면 따옴표째 — 확인 창에 실제 주소 모양 그대로
      return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/.test(v) ? v : `"${v.replace(/(["\\])/g, '\\$1')}"`;
    }
    return dotAtom();
  };
  const dotAtom = () => {
    if (!is('a')) fail('atom');
    let v = tk[p++].v;
    while (is('.')) { p++; if (!is('a')) fail('dot'); v += `.${tk[p++].v}`; }
    return v;
  };
  const domain = () => {
    if (is('lit')) return `[${tk[p++].v}]`;
    const d = dotAtom();
    return d;
  };
  const addrSpec = () => {
    const local = localPart();
    if (!is('@')) fail('at');
    p++;
    return `${local}@${domain()}`;
  };
  const phrase = () => {
    const words = [];
    let w;
    while ((w = word())) words.push(w.v);
    return words;
  };
  const mailbox = (group) => {
    // name-addr이면 phrase 뒤 '<', addr-spec이면 local@domain
    const save = p;
    const words = phrase();
    if (is('<')) {
      p++;
      const address = addrSpec();
      if (!is('>')) fail('angle');
      p++;
      return { name: words.join(' '), address, group };
    }
    p = save;
    return { name: '', address: addrSpec(), group };
  };
  const out = [];
  try {
    if (!tk.length) return { ok: true, mailboxes: [] };
    for (;;) {
      // group: phrase ':' [mailbox-list] ';'
      const save = p;
      const words = phrase();
      if (words.length && is(':')) {
        p++;
        const name = words.join(' ');
        if (!is(';')) {
          out.push(mailbox(name));
          while (is(',')) { p++; out.push(mailbox(name)); }
        }
        if (!is(';')) fail('group');
        p++;
      } else {
        p = save;
        out.push(mailbox(null));
      }
      if (p >= tk.length) break;
      if (!is(',')) fail('sep');
      p++;
      if (p >= tk.length) fail('trailing');
    }
  } catch (e) {
    if (e.parse) return { ok: false, error: e.message };
    throw e;
  }
  return { ok: true, mailboxes: out };
}
