// 업무 현황의 답변 요약(순수) — 턴이 끝날 때 chat.mjs가 활동 이벤트(events — 기기 간 동기화)에 `answer`로 적고, GET /tasks(task-board.mjs)가 그대로 싣는다.
// 의존은 가림 규칙(turn-status → secret-mask)뿐이다 — chat.mjs가 가져와도 순환이 생기지 않게 hub·events를 부르지 않는다.
import { maskBounded } from './turn-status.mjs';

/* ─── 답변 요약 ─── */
export const ANSWER_MAX = 300;
const MSGR_TAIL = /(?:^|\r?\n)MSGR: (?:handoff|done)[ \t]*(?:\r?\n[ \t]*)*$/; // 메신저 판정 줄(msgr-handoff.mjs parseMessengerDisposition) — 사용자에게 안 보이는 줄
const segmenter = typeof Intl?.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** 답변 → 한 줄 요약(순수). 원문 **전체**를 가린 뒤(turn-status와 같은 규칙·같은 64KB 상한) 공백을 한 칸으로 줄이고 300자(JS 글자 수) 안으로 자른다.
    자를 때는 글자 묶음(한글 음절·이모지 ZWJ 묶음·결합 문자) 경계에서 자르고 끝에 '…'를 붙인다. 빈 답은 null. 던지지 않는다. */
export function answerSummary(reply, max = ANSWER_MAX) {
  try {
    if (reply == null) return null;
    const flat = maskBounded(String(reply)).replace(MSGR_TAIL, '').replace(/\s+/g, ' ').trim();
    if (!flat) return null;
    if (flat.length <= max) return flat;
    const room = max - 1; // '…' 자리
    let out = '';
    for (const { segment } of segmenter ? segmenter.segment(flat) : Array.from(flat, (segment) => ({ segment }))) {
      if (out.length + segment.length > room) {
        if (!out) for (const cp of segment) { if (out.length + cp.length > room) break; out += cp; } // 첫 묶음 하나가 상한보다 길면 코드 포인트 경계에서
        break;
      }
      out += segment;
    }
    return `${out.trimEnd()}…`;
  } catch {
    return null;
  }
}

/** 활동 이벤트에 붙일 칸(순수) — 링크 범위 턴(evScrub: 팀 방·모름·기억 안 남김)은 msg·steps처럼 답도 싣지 않는다. 빈 답이면 칸 없음. */
export function turnAnswerField(reply, evScrub) {
  if (evScrub) return {};
  const answer = answerSummary(reply);
  return answer ? { answer } : {};
}
