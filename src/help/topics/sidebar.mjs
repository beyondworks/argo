// 사이드바(레일 옆 패널) — 회사 이름·검색, 결재 대기·업무 현황 줄, 팀별 에이전트 목록과 표시, 고정·순서·팀 접기·팀 이름, 아래 고정 줄(app/c/[ws]/layout.jsx와 맞춘다).
// 우클릭 메뉴·보관은 agent-menu 주제.
export default {
  id: 'sidebar',
  ko: {
    title: '사이드바 — 에이전트 목록과 표시',
    keywords: ['사이드바', '에이전트 목록', '에이전트 찾기', '검색', '새 메시지', '답변 작성 중', '점', '텔레그램 직통 봇 표시', '카드를 읽지 못했어요', '다시 읽기', '고정', '순서 변경', '팀 접기', '팀 이름 변경'],
    body: `사이드바는 왼쪽 레일 옆 패널입니다. 회사의 에이전트 목록이 여기 있습니다.

**맨 위**
- 회사 이름과 검색 단추가 있습니다. 검색을 누르면 "에이전트 찾기" 칸이 열리고, 이름·직무·팀으로 목록을 거릅니다. 맞는 에이전트가 없으면 "찾는 에이전트가 없어요."가 보입니다. Esc나 ✕로 닫습니다.
- "결재 대기": 누르면 결재 대기 화면이 열립니다. 대기 중인 결재 수가 오른쪽에 붙습니다.
- "업무 현황": 누르면 에이전트가 지금 하는 일을 실시간으로 보는 화면이 열립니다.

**에이전트 목록**
- "고정" 묶음이 맨 위이고, 그 아래 팀별로 묶입니다. 팀이 없는 에이전트는 "에이전트 N" 묶음에 있습니다.
- 묶음 이름을 누르면 접고 펼칩니다. 접힌 묶음 옆에는 에이전트 수가 보입니다. 접힘 상태는 이 기기에 남습니다.
- 팀 이름 옆 연필("팀 이름 변경")로 팀 이름을 바꿉니다.
- 에이전트를 누르면 1:1 대화가 열립니다. ⌘(윈도우 Ctrl)를 누른 채 누르면 지금 화면 옆에 듀얼 세션으로 엽니다.
- 줄에 마우스를 올리면 오른쪽에 "듀얼 세션" 단추와 "고정" 핀이 나옵니다. 고정한 에이전트는 핀이 늘 보이고 "고정" 묶음으로 갑니다.
- 같은 묶음 안에서 줄을 끌어 놓으면 순서가 바뀝니다.
- 줄을 오른쪽 클릭하면 "카드 열기·이름 바꾸기·보관·삭제" 메뉴가 나옵니다(에이전트 메뉴 도움말).

**에이전트 줄의 표시**
- 새 메시지 점(이름 옆): 아직 열어 보지 않은 답이나 글이 있습니다.
- 답변 작성 중(아바타 둘레의 은은한 깜빡임): 지금 답을 쓰고 있습니다.
- 텔레그램 직통 봇 점(아바타 모서리): 연결됨(이 기기에서 받는 중), 다른 기기에서 수신 중, 연결됐지만 수신 대기 — 세 가지입니다. 직통 봇은 에이전트 카드의 "연결·원문" 탭에서 붙입니다.
- "에이전트 카드 N개를 읽지 못했어요": 카드 파일을 읽지 못해 그 에이전트가 목록에서 빠졌다는 뜻입니다. 다른 프로그램이 파일을 열고 있다면 잠시 뒤 "다시 읽기"를 누르세요. 계속 안 되면 카드 파일이 깨졌는지 확인합니다.

**목록 아래**
- "보관된 에이전트 N": 보관한 에이전트가 있을 때 보입니다. 펼쳐서 "꺼내기"로 되돌립니다.
- "에이전트 영입": 데크의 영입 입력창으로 가서 바로 쓸 수 있게 합니다.
- 맨 아래에는 "피드백"(로그인했을 때), "휴지통", "설정", 회사 이름과 계정(로그인했으면 이메일과 "로그아웃")이 있습니다.

**화면에 따라 바뀌는 자리**
- 기억 화면에서는 에이전트 목록 자리에 기억 탐색기가, 아티팩트 화면에서는 폴더·종류·거르기가, 설정 화면에서는 설정 탭 목록이 나옵니다.`,
  },
  en: {
    title: 'Sidebar — the agent list and its indicators',
    keywords: ['sidebar', 'agent list', 'find an agent', 'search', 'new messages', 'writing a reply', 'dot', 'telegram bot indicator', 'could not read agent cards', 'read again', 'pin', 'reorder', 'collapse team', 'rename team'],
    body: `The sidebar is the panel next to the left rail. Your company's agent list lives here.

**Top**
- The company name and a search button. Search opens a "Find an agent" box that filters by name, role or team. With no match it says "No matching agents." Close it with Esc or ✕.
- "Pending approvals": opens the pending approvals screen. The number of waiting approvals shows on the right.
- "Work status": opens a live view of what your agents are doing.

**Agent list**
- The "Pinned" group is on top, then groups by team. Agents without a team are in the "Agents N" group.
- Click a group name to collapse or expand it. A collapsed group shows its agent count. The collapsed state is kept on this device.
- The pencil next to a team name ("Rename team") renames the team.
- Click an agent to open its one-on-one chat. Hold ⌘ (Ctrl on Windows) while clicking to open it beside the current screen as a dual session.
- Hover a row to see a "Dual session" button and a "Pin" button. Pinned agents always show the pin and move to the "Pinned" group.
- Drag a row within the same group to reorder.
- Right-click a row for "Open card · Rename · Archive · Delete" (see the Agent menu topic).

**Indicators on an agent row**
- New message dot (next to the name): there is a reply or message you have not opened.
- Writing a reply (a soft pulse around the avatar): the agent is writing an answer now.
- Telegram bot dot (avatar corner): connected (receiving on this device), receiving on another device, or connected but not receiving yet. Add a direct bot in the agent card's "Links & raw" tab.
- "Couldn't read N agent card(s)": a card file could not be read, so that agent is missing from the list. If another program has the file open, press "Read again" in a moment. If it keeps failing, check whether the card file is damaged.

**Below the list**
- "Archived agents N": shown when you have archived agents. Expand it and press "Restore" to bring one back.
- "Hire agents": jumps to the Deck hire box, ready to type.
- At the bottom: "Feedback" (when signed in), "Trash", "Settings", and the company name and account (email and "Sign out" when signed in).

**What changes with the screen**
- On Memory the agent list is replaced by the memory explorer, on Artifacts by folders, types and filters, and on Settings by the settings tab list.`,
  },
};
