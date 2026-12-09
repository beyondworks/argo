// 비밀 값 줄의 글 — 에이미 VaultSettings의 한 줄 설명(범위 · 끝 4자 · 마지막 사용 · 설명)과 같은 순서.
// 이름 규칙은 환경변수 이름(대문자·숫자·밑줄, 글자로 시작) — 에이전트 도구에 그 이름으로 넣고, lean-key 보관함 이름과 같다.

export function normalizeSecretName(v) {
  return String(v ?? '').toUpperCase().replace(/[\s-]+/g, '_').replace(/[^A-Z0-9_]/g, '').slice(0, 64);
}

export function validSecretName(v) {
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(String(v ?? ''));
}

/** @param {{tail?:string,lastUsedAt?:string|number,description?:string}} x */
export function secretDesc(x, { scope, t, ago }) {
  return [
    scope,
    x.tail ? t('secrets.tail', { tail: String(x.tail).slice(-4) }) : null,
    x.lastUsedAt ? t('secrets.usedAgo', { when: ago(x.lastUsedAt) }) : t('secrets.notUsed'),
    x.description || null,
  ].filter(Boolean).join(' · ');
}

// 조사 — 마지막 글자에 받침이 있으면 앞 것(이·을), 없으면 뒤 것(가·를). 영문은 읽는 소리로(L·M·N으로 끝나면 받침).
export function josa(word, withJong, without) {
  const w = String(word ?? '').trim();
  const c = w.charCodeAt(w.length - 1);
  let jong = false;
  if (c >= 0xac00 && c <= 0xd7a3) jong = (c - 0xac00) % 28 !== 0;
  else if (/[LMN0136780]$/i.test(w)) jong = true;
  return w + (jong ? withJong : without);
}

/**
 * POST /secrets 결과 → 화면 한 줄(백엔드 #1237 계약).
 * saved(granted면 「이 에이전트도 쓸 수 있게 했어요」) · cancelled · failed(too_short는 고정 문구, 입력 창 없음은 noInput, 나머지는 서버 문구).
 * @param {{result?:string, granted?:boolean, why?:string, error?:string}|null} d  응답 본문(409면 오류의 data)
 * @returns {{ok:boolean, key?:string, text?:string}}
 */
export function secretResultView(d) {
  if (!d?.result) return { ok: true };
  if (d.result === 'saved') return { ok: true, key: d.granted ? 'secrets.granted' : 'secrets.saved' };
  if (d.result === 'cancelled') return { ok: true, key: 'secrets.cancelled' };
  if (d.why === 'too_short') return { ok: false, key: 'secrets.tooShort' };
  if (['disabled', 'hosted', 'unsupported_os', 'no_dialog'].includes(d.why)) return { ok: false, key: 'secrets.noInput' };
  return d.error ? { ok: false, text: String(d.error) } : { ok: false, key: 'secrets.err' };
}
