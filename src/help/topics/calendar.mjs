// 캘린더 화면 — 왼쪽 레일 「캘린더」. 월·주·일·목록 보기, 색 기준, 만들기·빠른 입력·자세히, 반복, 끌어 옮기기, 내 일정·구글 캘린더·공휴일. 화면: app/c/[ws]/calendar/(문구 사전 calendar/dict.mjs).
export default {
  id: 'calendar',
  ko: {
    title: '캘린더 — 내 일정과 구글 캘린더',
    keywords: ['캘린더', '일정', '달력', '새 일정', '만들기', '반복 일정', '구글 캘린더', '내 일정', '공휴일', '월 보기', '주 보기', '일정 옮기기', '캘린더 연결'],
    body: `캘린더는 일정을 보고 만드는 화면입니다. 왼쪽 레일의 "캘린더"에서 엽니다.

**보기**
- 위쪽에서 "월"·"주"·"일"·"목록" 보기를 고르고, "이전"·"다음"·"오늘"로 옮겨 다닙니다.
- "색"으로 일정 색의 기준을 "캘린더"·"분류"·"에이전트" 가운데에서 고릅니다.
- 왼쪽 "캘린더 목록"에 작은 달력과 캘린더 목록이 있습니다.

**캘린더 목록**
- "내 일정": 아르고 안에 저장되는 캘린더입니다.
- 구글 계정을 연결하면 그 계정의 캘린더가 계정 아래에 한 줄씩 보입니다. 로그인이 끝난 계정은 "로그인 만료"와 "다시 연결"이 보입니다.
- "함께 보기" → "공휴일": 한국 공휴일을 함께 보여 줍니다.
- 구글 캘린더가 없으면 "캘린더 연결" 안내가 보입니다. "커넥터에서 연결" 또는 "계정 추가"를 누르면 구글 동의 화면이 열립니다(커넥터 도움말).
- 에이전트가 만들거나 고친 일정에는 "○○(에이전트)가 만들었거나 고친 일정"이 붙습니다.

**일정 만들기**
- 위쪽 "만들기"를 누르거나, 빈 칸을 누르면 "새 일정" 빠른 입력이 열립니다. 더 적을 것이 있으면 "자세히"를 누릅니다.
- 칸: 제목, 시작, 끝, 종일, 반복, 캘린더, 분류, 장소, 메모. "저장"을 누르면 "일정을 저장했습니다"와 "되돌리기"가 잠깐 보입니다.
- 반복: "반복 안 함"·"매일"·"매주"·"매월", 간격과 끝나는 날(비우면 계속)을 정합니다.
- 읽기 전용 캘린더에는 "이 캘린더는 읽기만 할 수 있습니다."가 보이고 고칠 수 없습니다.

**고치기와 옮기기**
- 일정을 누르면 내용이 열리고, 고치거나 "삭제"합니다. 삭제는 되돌릴 수 없습니다.
- 주·일 보기에서는 일정을 끌어 옮기고, 아래 끝을 끌어 길이를 바꿉니다. 폰에서는 끌기가 꺼져 있습니다.
- 반복 일정을 고치거나 지우면 "이 일정만"·"이 일정 및 이후 일정"·"모든 일정" 가운데 고릅니다.

**샘플**
- 연결 전에는 "샘플" 일정으로 둘러볼 수 있습니다. 샘플은 새로 고치면 처음으로 돌아갑니다.
- "이 버전은 캘린더 저장을 아직 제공하지 않아요"가 보이면 이 앱 버전에서는 일정을 저장할 수 없다는 뜻입니다.`,
  },
  en: {
    title: 'Calendar — your own events and Google Calendar',
    keywords: ['calendar', 'event', 'schedule', 'new event', 'create', 'recurring event', 'Google Calendar', 'my calendar', 'holidays', 'month view', 'week view', 'move event', 'connect a calendar'],
    body: `Calendar is where you view and create events. Open it from "Calendar" in the left rail.

**Views**
- Choose "Month", "Week", "Day" or "List" at the top, and move with "Previous", "Next" and "Today".
- "Color" colors events by "Calendar", "Category" or "Agent".
- The "Calendars panel" on the left holds a mini month and the calendar list.

**Calendar list**
- "My calendar": a calendar stored inside Argo.
- When a Google account is connected, each of its calendars shows as a row under the account. An account whose sign-in ended shows "Sign-in expired" and "Reconnect".
- "Also show" → "Holidays": shows Korean public holidays.
- With no Google calendar connected, a "Connect a calendar" note appears. "Connect in Connectors" or "Add account" opens the Google consent page (see the Connectors topic).
- Events an agent created or edited are marked "Created or edited by agent {name}".

**Creating events**
- Press "Create" at the top, or click an empty slot to open the "New event" quick form. Press "More options" for more fields.
- Fields: Title, Starts, Ends, All day, Repeat, Calendar, Category, Location, Notes. "Save" shows "Event saved" with "Undo" for a moment.
- Repeat: "Does not repeat", "Daily", "Weekly" or "Monthly", with an interval and an end date (blank = never).
- A read-only calendar shows "This calendar is read-only." and cannot be edited.

**Editing and moving**
- Click an event to open it, then edit it or "Delete". Deleting cannot be undone.
- In Week and Day views, drag an event to move it and drag its bottom edge to change its length. Dragging is off on phones.
- Editing or deleting a recurring event asks "This event", "This and following events" or "All events".

**Sample**
- Before connecting you can browse "Sample" events. Sample changes reset when you reload.
- "This version can't save events yet" means this app version cannot store events.`,
  },
};
