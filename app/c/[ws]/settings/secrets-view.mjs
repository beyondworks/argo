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
