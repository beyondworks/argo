// 데크(첫 화면) — 위젯 보드(편집·추가·잠자기·높이·폭), 오른쪽 열(자리 비운 사이·결재 대기·제안), 아래 영입 입력.
// 화면: app/c/[ws]/page.jsx·board.jsx·deck-widgets.jsx·deck-side.jsx. 에이전트가 읽는 숫자 셈법은 src/deck-metrics.mjs(argo_status와 같은 함수)와 맞춘다.
// 카드마다 자세한 설명은 따로 있다: 오늘 사용량(usage), 할 일·대기 작업(todos), 잠자기·제안(deck-side).
export default {
  id: 'deck',
  ko: {
    title: '데크 — 회사 계기판(첫 화면)과 위젯',
    keywords: ['데크', '계기판', '첫 화면', '위젯', '편집', '추가', '위젯 추가', '배치 편집', '기본 배치로 되돌리기', '높이 조절', '폭 조절', '숨기기', '진행 중인 작업', '연결 밀도', '기억 연결'],
    body: `데크는 회사에 들어가면 처음 보이는 화면입니다. 왼쪽 레일 맨 위 로고나 "데크" 아이콘을 누르면 언제든 돌아옵니다.

**화면 구성(기본 테마 글래스)**
- 위: 시간대 인사말과 오늘 날짜, 오른쪽에 "편집"·"추가"·"잠자기" 단추.
- 가운데: 위젯 보드. 기본 배치는 세 줄입니다 — "오늘 사용량"+"진행 중인 작업", "루틴"+"기억", "할 일"+"대기 작업".
- 아래: 에이전트 영입 입력창("Hire an agent —").
- 오른쪽 열: "자리 비운 사이"(보고할 것이 있을 때만), "결재 대기", "제안".

**위젯**
- 오늘 사용량: 연결한 러너마다 남은 한도와 오늘 쓴 양을 봅니다(오늘 사용량 도움말).
- 진행 중인 작업: 지금 도는 에이전트 작업을 최대 3개 보여 줍니다. 줄마다 진행 막대, "N단계", 걸린 시간, "진행 중" 표시가 있고, 누르면 그 에이전트 대화가 열립니다. 머리의 "실행 N · 오늘 N"을 누르면 활동 화면으로 갑니다. 도는 작업이 없으면 "지난 작업"을 보여 줍니다.
- 루틴: 켜진 루틴을 최대 3개, 시각·제목·에이전트와 함께 보여 줍니다. 점 색으로 오늘 곧 돎·오늘 돌았음·지난 실행 실패·오늘은 쉼을 알립니다. 머리의 개수를 누르면 루틴 화면으로 갑니다.
- 기억: 기억 건수, "이번 주 배운 주제 N건", 최근 기억 2건을 보여 줍니다. 머리의 건수를 누르면 기억 화면으로 갑니다.
- 할 일·대기 작업: 내 할 일과 나중에 에이전트에게 맡길 일을 적어 둡니다(할 일·대기 작업 도움말).

**배치 바꾸기**
- "편집"(배치 편집)을 누르면 위젯마다 손잡이(⠿)와 ⋯ 메뉴가 나옵니다. 끝내려면 "완료"를 누릅니다.
- 손잡이를 끌어 옮깁니다. 키보드로는 Space(또는 Enter)로 들고, 화살표로 옮기고, Enter로 놓고, Esc로 취소합니다.
- ⋯ 메뉴: "위로", "아래로", "높이 원래대로", "이 줄 폭 똑같이", "숨기기".
- 높이와 폭은 편집을 켜지 않아도 바꿉니다. 위젯 아래 가장자리를 끌면 높이, 위젯 사이 경계를 끌면 폭이 바뀝니다. 높이 경계를 두 번 누르면 원래대로, 폭 경계를 두 번 누르면 그 줄 폭이 똑같아집니다.
- "추가"를 누르면 숨긴 위젯 목록과 "기본 배치로 되돌리기"가 나옵니다. 숨긴 것이 없으면 "모든 위젯이 보이고 있어요"가 보입니다.
- ⌘Z로 배치 변경을 되돌리고, ⇧⌘Z로 다시 합니다. 배치는 기기마다, 회사마다 따로 저장됩니다.

**오른쪽 열의 결재 대기**
- 승인을 기다리는 결재 카드가 보이고, 그 자리에서 "승인"·"거절"합니다. 없으면 "결재할 것이 없어요"가 보입니다(결재 도움말).

**에이전트 영입 입력창**
- 필요한 전문가를 한 줄로 적고 "영입"을 누릅니다. 비어 있으면 "예시로 시작" 칩이, 쓰는 중에는 "이름"(비우면 자동)·"팀" 칸이 보입니다(에이전트 영입 도움말).

**다른 테마(그래파이트·아르고·리넨)**
- 오른쪽 열이 "결재함", "아침 조회 — 자리 비운 사이", "최근 활동"으로 바뀝니다.
- "추가"에서 예전 카드(기억 연결 다이얼, 구성, 최근 기억, 일별 기억 적립, 기억 그래프, 명판, 토큰)를 고를 수 있습니다. 글래스 테마에는 이 카드들이 없습니다.

**에이전트가 읽는 데크 숫자**(argo_status section=deck)
- 기억 수, 에이전트 수, 이번 주 배운 주제, 기억 연결 비율(연결 밀도)을 화면과 같은 셈법으로 읽습니다.
- 기억 연결: 링크가 1개 이상인 기억 수 ÷ (연결된 기억 + 고립된 기억) × 100, 반올림한 정수입니다. 링크는 기억 안의 \`[[제목]]\` 표기이고, 같은 두 기억 사이는 한 쌍으로 셉니다. 회사를 만들 때 생기는 안내 노트는 셈에서 뺍니다.
- 비율을 올리려면 고립된 기억을 다른 기억과 \`[[제목]]\` 링크로 잇습니다.`,
  },
  en: {
    title: 'Deck — the company dashboard (home screen) and widgets',
    keywords: ['deck', 'dashboard', 'home screen', 'widget', 'edit', 'add', 'add widget', 'edit layout', 'reset to default layout', 'resize height', 'resize width', 'hide', 'active work', 'memory links', 'link density'],
    body: `The Deck is the first screen you see in a company. Press the logo or the "Deck" icon at the top of the left rail to come back at any time.

**Layout (default Glass theme)**
- Top: a greeting for the time of day and today's date, with "Edit", "Add" and "Sleep" on the right.
- Center: the widget board. The default layout has three rows — "Today's usage" + "Active work", "Routines" + "Memory", "To-dos" + "Queue".
- Bottom: the hire box ("Hire an agent —").
- Right column: "While you were away" (only when there is something to report), "Pending approvals" and "Suggestions".

**Widgets**
- Today's usage: remaining limit and today's use for each connected runner (see the Today's usage topic).
- Active work: up to 3 running agent tasks. Each row has a progress bar, "N steps", elapsed time and a "Running" tag; click it to open that agent's chat. The header chip "N running · N today" opens Activity. With nothing running it shows "Past work".
- Routines: up to 3 enabled routines with time, title and agent. A dot shows runs soon today, ran today, last run failed, or off today. The header count opens Routines.
- Memory: the memory count, "Learned this week: N" and the 2 latest memories. The header count opens Memory.
- To-dos and Queue: your own to-dos and tasks to hand to agents later (see the To-dos & queue topic).

**Changing the layout**
- "Edit" (Edit layout) shows a grip (⠿) and a ⋯ menu on each widget. Press "Done" to finish.
- Drag the grip to move a widget. With the keyboard: Space (or Enter) lifts, arrows move, Enter drops, Esc cancels.
- The ⋯ menu: "Move up", "Move down", "Reset height", "Even out this row", "Hide".
- Height and width work without Edit mode. Drag a widget's bottom edge for height or the line between widgets for width. Double-click the height edge to reset it, or the width line to even out the row.
- "Add" lists hidden widgets plus "Reset to default layout". When nothing is hidden it says "Every widget is on the board".
- ⌘Z undoes a layout change and ⇧⌘Z redoes it. The layout is saved per device and per company.

**Pending approvals in the right column**
- Approval cards waiting for you, with "Approve" and "Reject" right there. When empty it says "Nothing to approve." (see the Approvals topic).

**Hire box**
- Describe the expert you need in one line and press "Hire". When empty it shows "Start from an example" chips; while you type, "Name" (auto if empty) and "Team" fields appear (see the Hire agents topic).

**Other themes (Graphite, Argo, Linen)**
- The right column becomes "Approvals", "Morning brief — while you were away" and "Recent activity".
- "Add" also offers the older cards (memory links dial, composition, recent memory, daily memory accrual, memory graph, nameplate, token). The Glass theme does not have these cards.

**Deck numbers an agent can read** (argo_status section=deck)
- Memory count, agent count, topics learned this week, and the linked-memory share (link density), with the same formulas as the screen.
- Memory links: memories with at least one link ÷ (linked + isolated memories) × 100, rounded to a whole number. A link is a \`[[title]]\` reference inside a memory, and each pair of memories counts once. The guide note created with a new company is left out.
- To raise it, link isolated memories to others with \`[[title]]\` links.`,
  },
};
