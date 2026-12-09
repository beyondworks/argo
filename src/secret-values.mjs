// 저장된 비밀 값 가림 — 에이전트 환경에 넣은 값(설정 › 비밀 값)이 대화 기록·작업 과정·상태 파일·로그로 나가지 않게 글자 그대로 가린다.
// 모양으로 가리는 규칙(secret-mask.mjs·maskKeyLike)은 "sk-…" 같은 꼴만 안다. 사용자가 넣은 값은 꼴이 정해져 있지 않으므로
// 이 프로세스가 실제로 꺼낸 값(에이전트 환경에 넣은 값·커넥터에 붙인 값)을 여기 적어 두고, 쓰기 전에 같은 글자를 찾아 바꾼다.
// 의존성 0(순수 + 프로세스 안 목록) — shared.mjs·secret-mask.mjs·thread.mjs가 순환 없이 부른다.
// 에이미 vault.ts scrub과 같은 규칙: 긴 값부터(한 값이 다른 값의 일부일 때 긴 쪽이 통째로 가려지게), 짧은 값(MIN_MASK 미만)은 저장 단계에서 받지 않는다.

/** 이보다 짧은 값은 저장하지 않는다(agent-secrets.mjs checkValue) — 짧은 값을 가리면 평범한 낱말이 가려지고, 안 가리면 샌다. */
export const MIN_MASK = 6;
const CAP = 512; // 프로세스에 적어 두는 값 수 상한 — 넘으면 오래된 것부터 뺀다(바꾼 값·지운 값도 한동안 가린다)

/** 값 → 이름. Map은 넣은 순서를 지켜 오래된 것부터 뺄 수 있다. */
const known = new Map();
let sorted = null; // 긴 값부터 — 바뀔 때만 다시 만든다

/** 가릴 값 등록(이름은 가린 자리에 표시). 짧거나 문자열이 아니면 무시한다. */
export function rememberSecretValue(name, value) {
  if (typeof value !== 'string' || value.length < MIN_MASK) return;
  if (known.has(value)) known.delete(value);
  known.set(value, String(name || 'SECRET'));
  while (known.size > CAP) known.delete(known.keys().next().value);
  sorted = null;
}

/** 시험용 — 목록 비우기. */
export function forgetAllSecretValues() { known.clear(); sorted = null; }

export const hasSecretValues = () => known.size > 0;

const marker = (name) => `[${name} 가림]`;

/** 등록된 값을 글자 그대로 모두 바꾼다(순수 문자열 바꾸기 — 정규식이 아니라 입력 길이 × 값 수에 선형). JSON 이스케이프 꼴도 같이 바꾼다. */
export function maskSecretValues(s) {
  if (s == null || !known.size) return s;
  let out = String(s);
  if (!sorted) sorted = [...known.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [v, name] of sorted) {
    if (out.includes(v)) out = out.split(v).join(marker(name));
    const esc = JSON.stringify(v).slice(1, -1); // 값에 따옴표·역슬래시가 있으면 JSON 안에서는 다른 글자다
    if (esc !== v && out.includes(esc)) out = out.split(esc).join(marker(name));
  }
  return out;
}

/** 객체·배열 속 글자를 모두 가린다(대화 기록 한 줄 객체 등). 걸린 값이 없으면 같은 객체를 돌려준다.
    JSON 글을 통째로 바꾸지 않는다 — 값이 이스케이프 한가운데(`\n12345`의 `n12345`)에 걸리면 JSON이 깨진다. */
export function maskSecretValuesDeep(value, depth = 0) {
  if (!known.size || value == null || depth > 32) return value;
  if (typeof value === 'string') return maskSecretValues(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((x) => { const y = maskSecretValuesDeep(x, depth + 1); if (y !== x) changed = true; return y; });
    return changed ? out : value;
  }
  let changed = false;
  const out = {};
  for (const [k, x] of Object.entries(value)) { const y = maskSecretValuesDeep(x, depth + 1); if (y !== x) changed = true; out[k] = y; }
  return changed ? out : value;
}
