// 사이드바 에이전트 우클릭 메뉴 — 카드 열기·이름 바꾸기·보관·삭제, 보관된 에이전트 꺼내기(app/c/[ws]/layout.jsx crewMenuItems와 맞춘다).
export default {
  id: 'agent-menu',
  ko: {
    title: '에이전트 메뉴 — 우클릭으로 카드 열기 · 이름 바꾸기 · 보관 · 삭제',
    keywords: ['우클릭', '오른쪽 클릭', '에이전트 메뉴', '카드 열기', '이름 바꾸기', '보관', '보관된 에이전트', '꺼내기', '숨기기', '에이전트 삭제', '복구'],
    body: `사이드바의 에이전트 줄을 오른쪽 클릭하면 메뉴가 열립니다. 키보드로는 줄에서 메뉴 키나 Shift+F10을 누릅니다.

**메뉴 항목**
- "카드 열기": 그 에이전트의 대화를 열고 에이전트 카드를 띄웁니다.
- "이름 바꾸기": "에이전트 이름 바꾸기" 창에 새 이름을 적고 확인합니다. 대화와 기억은 그대로입니다.
- "보관": 에이전트를 목록에서 빼서 "보관된 에이전트" 묶음으로 옮깁니다. 지우는 것이 아니라 잠시 치워 두는 것입니다. 보고 있던 그 에이전트 대화는 닫힙니다.
- "삭제": "에이전트 삭제" 창이 열립니다. 에이전트 이름과 "삭제하겠습니다"를 똑같이 입력해야 실행됩니다. 카드는 보관함으로 옮겨져 복구할 수 있고, 이 에이전트가 남긴 기억은 회사에 그대로 남습니다. 대화 화면 카드의 "삭제"와 같은 창입니다.

**보관된 에이전트**
- 보관한 에이전트가 있으면 목록 아래 "보관된 에이전트 N"이 보입니다. 눌러서 펼칩니다.
- 줄의 "꺼내기"를 누르면 원래 목록으로 돌아옵니다.
- 보관된 에이전트 줄도 오른쪽 클릭하면 같은 메뉴가 열립니다("보관"은 빠집니다).

**보관과 삭제의 차이**
- 보관: 목록에서만 숨깁니다. "꺼내기"로 바로 되돌립니다.
- 삭제: 에이전트를 회사에서 내보냅니다. 이 에이전트에 걸린 루틴은 "에이전트 없음"으로 멈춥니다.`,
  },
  en: {
    title: 'Agent menu — right-click to open card · rename · archive · delete',
    keywords: ['right-click', 'context menu', 'agent menu', 'open card', 'rename', 'archive', 'archived agents', 'restore', 'hide agent', 'delete agent', 'recover'],
    body: `Right-click an agent row in the sidebar to open a menu. With the keyboard, press the Menu key or Shift+F10 on the row.

**Menu items**
- "Open card": opens that agent's chat with the agent card.
- "Rename": type a new name in the "Rename agent" window and confirm. Chats and memories stay as they are.
- "Archive": removes the agent from the list into the "Archived agents" group. It is not deleted, just put away. If you were viewing that agent's chat, it closes.
- "Delete": opens the "Delete agent" window. You must type the agent's name and "delete this agent" exactly. The card moves to the archive and can be recovered; memories this agent left stay with the company. It is the same window as "Delete" on the agent card in the chat.

**Archived agents**
- When you have archived agents, "Archived agents N" shows below the list. Click it to expand.
- Press "Restore" on a row to put it back in the list.
- Right-clicking an archived agent opens the same menu (without "Archive").

**Archive vs. delete**
- Archive: only hides the agent from the list. "Restore" brings it right back.
- Delete: removes the agent from the company. Routines assigned to it stop as "Agent missing".`,
  },
};
