// 데크 오른쪽 열과 잠자기 — 자리 비운 사이·잠자는 동안, 잠자기 단추, 제안(규칙: 멈춘 일·루틴 없는 에이전트·쉬는 에이전트). 화면: app/c/[ws]/deck-side.jsx.
export default {
  id: 'deck-side',
  ko: {
    title: '잠자기 · 자리 비운 사이 · 제안 — 데크 오른쪽 열',
    keywords: ['잠자기', '깨우기', '잠자는 중', '잠자는 동안', '자리 비운 사이', '제안', '제안 취소', '쉬고 있는 에이전트', '멈춘 일', '방해 금지'],
    body: `데크 오른쪽 열(기본 테마 글래스)에는 "자리 비운 사이", "결재 대기", "제안"이 차례로 있습니다. 잠자기 단추는 데크 위쪽 오른쪽에 있습니다.

**잠자기**
- 데크 위쪽 "잠자기"를 누르면 "잠자는 중 · 깨우기"로 바뀝니다. 에이전트의 일은 멈추지 않습니다.
- 잠자는 동안 오른쪽 열의 제목이 "잠자는 동안"으로 바뀌고, 잠든 때부터 처리한 일을 셉니다.
- "잠자는 중 · 깨우기"를 다시 누르면 깹니다. 깬 뒤 12시간 동안은 잠든 때부터 한 일을 "자리 비운 사이"에 한 번에 보여 줍니다.
- 잠자기 상태는 이 기기에만 저장됩니다. 다른 기기의 데크에는 적용되지 않습니다.

**자리 비운 사이**
- 마지막으로 데크를 본 뒤(최대 16시간 전부터) 처리한 지시 수와 남긴 기억 수를 "지시 N건을 처리하고 기억 N건을 남겼어요"로 보여 줍니다.
- 오류가 있으면 "오류 N건 보기"가 붙고, 누르면 활동 화면으로 갑니다.
- 보고할 것이 없으면 이 칸은 보이지 않습니다.

**제안**
- 에이전트에게 맡길 만한 다음 일을 최대 3건 보여 줍니다. 지금의 활동·루틴 기록만으로 만들고, AI를 부르지 않습니다.
  - "멈춘 일을 다시 맡길까요?": 최근 24시간 안에 끝나지 못한 일이 있을 때. 단추를 누르면 그 에이전트 대화에 "방금 멈춘 일 다시 해 줘"가 들어갑니다.
  - "매일 하는 일을 루틴으로 맡길까요?": 켜진 루틴이 없는 에이전트가 있을 때. "루틴 만들기"를 누르면 루틴 화면으로 갑니다.
  - "쉬고 있는 에이전트가 있어요": 며칠째 맡은 일이 없는 에이전트가 있을 때. 단추를 누르면 그 에이전트 대화에 "이번 주에 맡길 만한 일 3개 제안해 줘"가 들어갑니다.
- 대화 입력창에 들어간 글은 보내지 않습니다. 확인하고 직접 보냅니다.
- "취소"를 누르면 그 제안을 숨깁니다. 숨긴 것은 이 기기에만 기억됩니다.
- 제안할 것이 없으면 "지금은 제안할 것이 없어요."가 보입니다.

**다른 테마**
- 그래파이트·아르고·리넨 테마에는 잠자기 단추와 제안이 없고, 오른쪽 열에 "아침 조회 — 자리 비운 사이"와 "최근 활동"이 보입니다.`,
  },
  en: {
    title: 'Sleep · While you were away · Suggestions — the Deck right column',
    keywords: ['sleep', 'wake', 'sleeping', 'while asleep', 'while you were away', 'suggestions', 'dismiss suggestion', 'idle agent', 'stopped task', 'do not disturb'],
    body: `The Deck right column (default Glass theme) shows "While you were away", "Pending approvals" and "Suggestions", in that order. The Sleep button is at the top right of the Deck.

**Sleep**
- Press "Sleep" at the top of the Deck and it becomes "Sleeping · Wake". Agents keep working.
- While asleep, the right column heading becomes "While asleep" and counts the work done since you went to sleep.
- Press "Sleeping · Wake" to wake. For 12 hours after waking, "While you were away" shows everything done since you went to sleep.
- Sleep is saved on this device only. It does not apply to the Deck on other devices.

**While you were away**
- Shows the tasks handled and memories saved since you last viewed the Deck (at most the last 16 hours): "{turns} tasks handled, {learned} memories saved."
- With errors, "See {n} errors" appears and opens Activity.
- When there is nothing to report, this block is hidden.

**Suggestions**
- Up to 3 next tasks worth handing to an agent. They are built from current activity and routine records only, without calling an AI.
  - "Hand the stopped task over again?": a task in the last 24 hours did not finish. The button puts "Please retry the task that stopped" in that agent's composer.
  - "Make a daily task a routine?": an agent has no enabled routine. "Create a routine" opens Routines.
  - "An agent is idle": an agent has had no task for several days. The button puts "Suggest 3 tasks I could give you this week" in that agent's composer.
- Text placed in the composer is not sent; review it and send it yourself.
- "Dismiss" hides a suggestion. Hidden suggestions are remembered on this device only.
- With nothing to suggest it says "No suggestions right now."

**Other themes**
- Graphite, Argo and Linen have no Sleep button or Suggestions; the right column shows "Morning brief — while you were away" and "Recent activity".`,
  },
};
