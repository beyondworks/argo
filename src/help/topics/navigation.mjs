// 화면 지도 — 왼쪽 레일 메뉴(navMenu 순서), 사이드바(옆 패널), 상단바, 설정 탭. app/c/[ws]/layout.jsx와 맞춘다.
// test/help-coverage.test.mjs가 레일 화면·설정 탭마다 주제가 있는지 검사한다.
export default {
  id: 'navigation',
  ko: {
    title: '화면 지도 — 왼쪽 레일 · 사이드바 · 상단바에서 화면 찾기',
    keywords: ['어디', '어디서', '위치', '화면 찾기', '왼쪽 레일', '레일', '아이콘', '메뉴', '화면 목록', '상단바', '길 찾기', '처음 사용'],
    body: `아르고 화면은 세 부분입니다: 맨 왼쪽 아이콘 줄(왼쪽 레일), 그 옆 패널(사이드바), 오른쪽 큰 화면. 아래는 기본 테마(글래스) 기준입니다.

**왼쪽 레일 — 위에서부터**
- 맨 위 로고: 데크로 갑니다.
- 1 데크: 첫 화면. 위젯·결재 대기·제안·에이전트 영입.
- 2 회의실: 여러 에이전트를 @로 불러 한 방에서 의논.
- 3 경쟁 시안: 같은 과제를 모델 여러 개로 동시에 맡기고 하나를 채택.
- 4 기억: 노트·산출물·대화·일지와 기억 구.
- 5 아티팩트: 에이전트가 만든 파일과 첨부를 한곳에서 봄.
- 6 루틴: 예약 실행과 목표 하트비트.
- 7 메일: 구글 계정 메일(받기·쓰기·보내기).
- 8 캘린더: 내 일정과 구글 캘린더.
- 9 활동: 지난 일의 타임라인과 다시 실행.
- 10 스킬·도구: 스킬과 MCP 도구 설치.
- 맨 아래 톱니바퀴: 설정.
- 아이콘에 마우스를 올리면 이름이 보입니다. 쪽지함은 레일에 없고, 쪽지함 화면을 열고 있을 때만 보입니다.

**사이드바(레일 옆 패널) — 위에서부터**
- 회사 이름과 검색 단추(에이전트 찾기).
- "결재 대기"(대기 수 표시) → 결재 대기 화면.
- "업무 현황" → 에이전트가 지금 하는 일.
- 팀별 에이전트 목록(고정·팀 묶음), "보관된 에이전트 N", "에이전트 영입".
- 아래 고정: "피드백"(로그인했을 때), "휴지통"(지운 대화 수), "설정", 계정·로그아웃.
- 화면에 따라 이 자리가 바뀝니다: 기억 화면은 기억 탐색기, 아티팩트 화면은 폴더·종류·거르기, 설정 화면은 설정 탭 목록이 나옵니다.

**상단바**
- 지금 화면 이름이 보입니다. 에이전트 대화에서는 "패널"·"카드"·"새 대화"·"듀얼 세션"이 여기에 붙습니다.
- 새 버전이 있으면 "업데이트"가 보입니다.
- 폰처럼 좁은 화면에서는 상단바 "메뉴" 단추로 사이드바를 엽니다.

**설정 탭**
- 일반 · AI 연결 · 연결 · 커넥터 · 비밀 값 · 기기·데이터 · 위험 구역(설정 도움말).

**다른 테마(그래파이트·아르고·리넨)**
- 왼쪽 레일이 없습니다. 같은 화면 목록이 사이드바 "회사" 메뉴에 있고, 쪽지함도 그 메뉴에 있습니다. 테마는 설정 → 일반에서 바꿉니다.`,
  },
  en: {
    title: 'Screen map — finding screens in the left rail, sidebar and top bar',
    keywords: ['where', 'where is', 'location', 'find a screen', 'left rail', 'rail', 'icon', 'menu', 'screen list', 'top bar', 'navigation', 'getting started'],
    body: `Argo has three parts: the icon strip on the far left (the left rail), the panel next to it (the sidebar), and the main screen on the right. This describes the default Glass theme.

**Left rail — from the top**
- Logo at the very top: goes to the Deck.
- 1 Deck: the home screen. Widgets, pending approvals, suggestions, hiring agents.
- 2 Meeting Room: call several agents with @ and discuss in one room.
- 3 Contest: give one brief to several models at once and adopt one draft.
- 4 Memory: notes, outputs, conversations, journal and the memory sphere.
- 5 Artifacts: files your agents made and attachments, in one place.
- 6 Routines: scheduled runs and goal heartbeats.
- 7 Mail: Google account mail (read, write, send).
- 8 Calendar: your own events and Google Calendar.
- 9 Activity: a timeline of past work, with re-run.
- 10 Skills & Tools: install skills and MCP tools.
- Gear at the bottom: Settings.
- Hover an icon to see its name. Mailbox is not in the rail; it only shows while the Mailbox screen is open.

**Sidebar (the panel next to the rail) — from the top**
- Company name and a search button (Find an agent).
- "Pending approvals" (with a count) → the pending approvals screen.
- "Work status" → what your agents are doing now.
- Agent list by team (pinned, team groups), "Archived agents N", "Hire agents".
- Fixed at the bottom: "Feedback" (when signed in), "Trash" (deleted chat count), "Settings", account and sign out.
- This area changes with the screen: Memory shows the memory explorer, Artifacts shows folders, types and filters, and Settings shows the settings tab list.

**Top bar**
- Shows the current screen name. In an agent chat it also holds "Panel", "Card", "New chat" and "Dual session".
- When a new version is available, "Update" appears.
- On narrow screens such as phones, the "Menu" button in the top bar opens the sidebar.

**Settings tabs**
- General · AI connection · Connections · Connectors · Secrets · Devices & data · Danger zone (see the Settings topic).

**Other themes (Graphite, Argo, Linen)**
- There is no left rail. The same screens are in the sidebar "Company" menu, which also lists Mailbox. Change the theme in Settings → General.`,
  },
};
