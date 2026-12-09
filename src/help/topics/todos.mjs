// 할 일·대기 작업 위젯(데크) — 적기·끝냄·수정·삭제(되돌리기)·끝낸 항목 보기, 대기 작업의 맡길 에이전트·맡기기. 화면: app/c/[ws]/deck-widgets.jsx TodoWidget·QueueWidget.
export default {
  id: 'todos',
  ko: {
    title: '할 일 · 대기 작업 — 데크에 적어 두고 에이전트에게 맡기기',
    keywords: ['할 일', '대기 작업', '맡기기', '맡길 에이전트', '나중에 맡길 일', '끝냄으로 표시', '끝낸 항목 보기', '기한', '기한 지남', '오늘까지', '투두', '체크리스트'],
    body: `"할 일"과 "대기 작업"은 데크의 위젯 두 개입니다. 기본 배치에서 맨 아래 줄에 나란히 있습니다.

**할 일 — 내가 할 일**
- 위쪽 칸("할 일 적기 · Enter")에 적고 Enter를 누르면 목록에 들어갑니다.
- 줄 앞의 동그라미를 누르면 끝냄으로 표시됩니다. 끝낸 항목은 아래 "끝낸 항목 N개 보기"에서 보고, 동그라미를 다시 누르면 끝내지 않은 것으로 되돌립니다. "끝낸 항목 접기"로 닫습니다.
- 줄에 마우스를 올리면 "수정"(연필)과 "삭제"(휴지통)가 나옵니다. 수정은 그 자리에서 고치고 Enter로 저장, Esc로 취소합니다.
- 삭제하면 "지웠어요."와 "되돌리기"가 약 6초 동안 보입니다. 그 안에 누르면 되살아납니다.
- 기한이 있는 항목에는 "기한 지남"·"오늘까지"·"곧 기한" 표지가 줄 끝에 붙습니다.
- 머리의 숫자는 아직 끝내지 않은 항목 수입니다.

**대기 작업 — 나중에 에이전트에게 맡길 일**
- 위쪽 칸("나중에 맡길 일 적기 · Enter")에 적고, 오른쪽 "맡길 에이전트"에서 에이전트를 고릅니다. 정하지 않으면 "아직 안 정함"으로 남습니다.
- 줄 끝 "맡기기"를 누르면 그 항목이 끝냄으로 바뀌고, 고른 에이전트(정하지 않았으면 목록의 첫 에이전트)의 대화가 열리며 입력창에 그 글이 들어갑니다. 보내지는 않습니다. 확인하고 직접 보냅니다.
- 수정·삭제·되돌리기·"끝낸 항목 N개 보기"는 할 일과 같습니다.

**목록이 길 때**
- 위젯 머리와 입력칸은 그대로 있고, 아래 목록만 스크롤됩니다. 위젯 높이는 아래 가장자리를 끌어 늘립니다(데크 도움말).
- "이 버전은 아직 저장하지 못해요."가 보이면 이 앱 버전에서는 두 위젯에 저장할 수 없다는 뜻입니다.`,
  },
  en: {
    title: 'To-dos & Queue — notes on the Deck and handing work to agents',
    keywords: ['to-dos', 'to-do', 'queue', 'hand over', 'agent to hand it to', 'task for later', 'mark done', 'show done', 'due date', 'overdue', 'due today', 'checklist'],
    body: `"To-dos" and "Queue" are two Deck widgets. In the default layout they sit side by side on the bottom row.

**To-dos — things you will do**
- Type in the top box ("Add a to-do · Enter") and press Enter to add it.
- Click the circle at the start of a row to mark it done. Done items are under "Show {n} done"; click the circle again to mark one not done. "Hide done" closes the list.
- Hover a row to see "Edit" (pencil) and "Delete" (trash). Edit in place, Enter saves, Esc cancels.
- After a delete, "Deleted." and "Undo" show for about 6 seconds. Press Undo to bring it back.
- Items with a due date get an "Overdue", "Due today" or "Due soon" tag at the end of the row.
- The header number counts items not yet done.

**Queue — work to hand to an agent later**
- Type in the top box ("Note a task for later · Enter") and pick an agent in "Agent to hand it to" on the right. If you do not pick one, it stays "Not decided".
- "Hand over" at the end of a row marks it done and opens the chosen agent's chat (or the first agent in the list if none was chosen) with the text in the composer. It is not sent; review it and send it yourself.
- Edit, delete, undo and "Show {n} done" work the same as To-dos.

**Long lists**
- The widget header and input stay put; only the list below scrolls. Drag the widget's bottom edge to make it taller (see the Deck topic).
- "This version cannot save these yet." means this app version cannot store items in these two widgets.`,
  },
};
