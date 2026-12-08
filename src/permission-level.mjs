// 에이전트별 권한(대화창 아래 권한 고르기 — 유건 요청 2026-12-08 「대화창 아래에 권한 설정, 모델 및 러너 선택 가능하게 해주고
// 이 기능들은 백단에서도 제대로 작동할 수 있게 구현」). 카드 frontmatter `permission:` 한 칸이다.
//   ''(없음) = 회사 풀 오토 스위치를 따른다(종전 동작 그대로) · 'ask' = 승인 받기(회사가 켜져 있어도 이 에이전트는 결재)
//   'full' = 전체 권한(회사가 꺼져 있어도 이 에이전트의 주인 직접 턴은 풀 오토)
// 이 값은 "풀 오토인가"의 회사 쪽 입력만 바꾼다. 주인 직접 턴 판정(chat.mjs ownerDirect)·메신저 맥락 판정(connectors.mjs
// fullAutoAllowed)·고위험 예외(발송·삭제·결제·민감 설정 — connectorAlwaysNeedsApproval)는 그대로 그 위에 AND로 걸린다.
// 순수 모듈 — 파일·네트워크 없음(chat.mjs·connectors.mjs·persona.mjs·hub.mjs가 같이 쓴다).

export const AGENT_PERMISSIONS = Object.freeze(['ask', 'full']);

/** 카드 값 정규화 — 'ask'·'full'만 살리고 그 밖(빈 값·오타·대문자·공백·다른 타입)은 ''(회사 설정을 따름). */
export function normalizeAgentPermission(v) {
  return typeof v === 'string' && AGENT_PERMISSIONS.includes(v) ? v : '';
}

/** 이 에이전트의 풀 오토 여부(턴 종류 판정 전) — 'full'→true, 'ask'→false, 그 밖→회사 스위치가 정확히 true일 때만.
    전 입력에서 boolean을 돌려준다(예외 없음). 호출부가 주인 직접 턴·메신저 맥락 판정을 반드시 AND로 건다. */
export function effectiveFullAuto(opts) {
  const { companyFullAuto, agentPermission } = opts && typeof opts === 'object' ? opts : {}; // null·원시값도 예외 없이(전 입력 boolean)
  const p = normalizeAgentPermission(agentPermission);
  if (p === 'full') return true;
  if (p === 'ask') return false;
  return companyFullAuto === true;
}
