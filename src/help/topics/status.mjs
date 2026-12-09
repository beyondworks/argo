// 업무 현황 화면 — 사이드바 「업무 현황」. 요약 타일 3개, 회신하지 않은 결론(확인·모두 확인·되돌리기), 확인이 필요한 일, 지금 일하는 중, 다음 지시를 기다리는 에이전트. 화면: app/c/[ws]/status/.
export default {
  id: 'status',
  ko: {
    title: '업무 현황 — 에이전트가 지금 하는 일 실시간으로 보기',
    keywords: ['업무 현황', '실시간', '지금 하는 일', '일하는 중', '확인 필요', '회신하지 않은 결론', '모두 확인', '단계 보기', '다음 지시를 기다리는 에이전트', '현황'],
    body: `업무 현황은 아르고 에이전트가 지금 하는 일을 실시간으로 보는 화면입니다. 사이드바 위쪽 "업무 현황"을 누르면 열립니다.

**위쪽**
- 오른쪽에 "실시간" 표시와 "새로 고침" 단추가 있습니다. 화면이 보이는 동안 5초마다 새로 읽고, 다른 탭을 보는 동안은 "멈춤"으로 바뀌어 읽지 않습니다.
- 요약 타일 세 개:
  - "일하는 중": 지금 도는 작업 수와 단계 진행 수.
  - "확인 필요": 승인을 기다리는 일의 수.
  - "연결": 일하는 에이전트 수 / 전체 에이전트 수, 지시를 기다리는 에이전트 수.

**회신하지 않은 결론**
- 최근 24시간 안에 끝난 일 가운데 아직 확인하지 않은 것입니다. 날짜별로 묶이고, 어디서 온 일인지(1:1 대화·회의실·루틴·위임·경쟁 시안)와 실패 여부가 붙습니다.
- 줄마다 "확인"을 누르면 목록에서 빠집니다. "모두 확인"은 한 번에 뺍니다. 누른 뒤 6초 동안 "되돌리기"가 보입니다.
- 오래된 것은 "이전 N건 더 보기"로 엽니다.

**확인이 필요한 일**
- 승인을 기다리는 결재 카드입니다. 있을 때만 보이고, 여기서 바로 "승인"·"거절"합니다(결재 도움말).

**지금 일하는 중**
- 작업마다 에이전트, 어디서 온 일인지, "… 시작", 지금 단계, 최근에 쓴 글 일부가 카드로 보입니다.
- "단계 보기"로 진행 단계를 펼치고 "단계 접기"로 닫습니다.
- 카드 아래 "대화 열기"로 그 에이전트 대화로 갑니다.
- 도는 작업이 없으면 "지금 도는 작업이 없어요."가 보입니다.

**다음 지시를 기다리는 에이전트**
- 지금 일하지 않는 에이전트가 칩으로 보입니다. 누르면 그 에이전트 대화가 열립니다.`,
  },
  en: {
    title: 'Work status — see what your agents are doing, live',
    keywords: ['work status', 'live', 'what agents are doing', 'working', 'needs you', 'results to check', 'mark all', 'show steps', 'agents waiting for work', 'status board'],
    body: `Work status is a live view of what your Argo agents are doing. Open it with "Work status" near the top of the sidebar.

**Top**
- On the right are a "Live" badge and a "Refresh" button. It refreshes every 5 seconds while the page is visible and shows "Paused" while you are on another tab.
- Three summary tiles:
  - "Working": tasks running now and how many have steps in progress.
  - "Needs you": how many items wait for your approval.
  - "Agents": active agents / all agents, and how many are waiting for work.

**Results to check**
- Work finished in the last 24 hours that you have not checked yet. It is grouped by day and labelled with where it came from (Chat, Meeting room, Routine, Delegated, Compete) and whether it failed.
- "Got it" on a row removes it from the list; "Mark all" removes all of them. "Undo" shows for 6 seconds afterwards.
- "Show {n} older" opens older items.

**Needs you**
- Approval cards waiting for you. Shown only when there are some; "Approve" or "Reject" right here (see the Approvals topic).

**Working now**
- One card per task with the agent, where it came from, "started …", the current stage and part of the latest text.
- "Show steps" opens the steps and "Hide steps" closes them.
- "Open chat" at the bottom of a card opens that agent's chat.
- With nothing running it says "Nothing is running right now."

**Agents waiting for work**
- Agents that are not working now, shown as chips. Click one to open its chat.`,
  },
};
