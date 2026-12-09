// 오늘 사용량 위젯(데크) — 러너별 슬라이드, 구독 남은 %·5시간/주간 한도, API 금액·토큰. 화면: app/c/[ws]/deck-widgets.jsx UsageWidget.
export default {
  id: 'usage',
  ko: {
    title: '오늘 사용량 — 러너별 남은 한도와 금액',
    keywords: ['오늘 사용량', '사용량', '남은 한도', '남음', '5시간 한도', '주간 한도', '리셋', '구독', 'Sub', 'API', '금액', '토큰', '한도 막대'],
    body: `"오늘 사용량"은 데크의 위젯입니다. 연결한 러너(AI 엔진)마다 한 장씩, 남은 한도나 오늘 쓴 양을 보여 줍니다.

**넘겨 보기**
- 러너가 여럿이면 카드 머리에 점이 러너 수만큼 보입니다. 점을 누르거나, 옆으로 밀거나(끌기), 카드를 고른 뒤 ←/→ 키로 넘깁니다.
- 순서는 한도를 많이 쓴 구독 러너가 먼저이고, 그다음이 나머지 연결 러너입니다.

**구독으로 연결한 러너("Sub" 표시)**
- 고리 가운데 숫자는 "N% 남음"입니다. 여러 한도 가운데 가장 많이 쓴 한도를 기준으로 셉니다. 많이 쓸수록 고리 색이 경고색으로 바뀝니다.
- 아래에 한도마다 막대가 있습니다: "5시간 한도", "주간 한도"(러너에 따라 다른 기간 한도). 막대 옆에 "N% 사용", 아래에 "… 뒤 리셋"이 보입니다.
- 아직 한도 값이 없으면 "—"로 보입니다. Claude·Codex는 "그 러너와 한 번 대화하면 남은 사용량과 리셋까지 남은 시간이 보여요"라고 안내합니다. 한도를 알려 주지 않는 러너는 "이 러너는 남은 한도를 아르고에 알려 주지 않아요"가 보입니다.

**API 키로 연결한 러너("API" 표시)**
- 고리 가운데에 오늘 쓴 금액(달러)이 보이고, 아래에 "토큰"(오늘 쓴 토큰 수)과 "금액"이 있습니다. 금액을 알 수 없으면 "금액 모름"이 보입니다.

**러너가 없을 때**
- "러너를 연결하면 사용 한도가 보여요"와 "설정에서 연결하기" 단추가 보입니다. 단추는 설정 → AI 연결로 갑니다.
- 러너 연결에 문제가 있으면 그 안내도 이 위젯 안에 보입니다.

**다른 곳의 사용량**
- 대화 입력창 아래 오른쪽에도 지금 러너의 한도 막대가 있습니다.
- 에이전트 카드 → 개요 → 상세 정보에서 그 에이전트가 처리한 턴과 토큰을 봅니다.
- 구독 사용량은 그 구독의 한도에서, API 키 사용량은 발급처 청구로 나갑니다(요금제 도움말).`,
  },
  en: {
    title: "Today's usage — remaining limit and cost per runner",
    keywords: ["today's usage", 'usage', 'remaining limit', 'left', '5-hour limit', 'weekly limit', 'resets', 'subscription', 'Sub', 'API', 'cost', 'tokens', 'limit bar'],
    body: `"Today's usage" is a Deck widget. It shows one slide per connected runner (AI engine), with the remaining limit or today's use.

**Moving between runners**
- With several runners, the card header shows one dot per runner. Click a dot, swipe or drag sideways, or focus the card and use ←/→.
- Subscription runners that have used the most come first, then the other connected runners.

**Runners connected by subscription ("Sub" tag)**
- The number in the ring is "N% left", based on whichever limit is most used. The ring turns to a warning color as you get close.
- Below, each limit has a bar: "5-hour limit" and "Weekly limit" (or another window, depending on the runner), with "N% used" and "resets in …".
- With no limit data yet it shows "—". For Claude and Codex it says "Chat with {name} once to see what is left and when it resets." Runners that do not report limits show "This runner does not report its remaining limit to Argo."

**Runners connected by API key ("API" tag)**
- The ring shows today's cost in dollars, with "Tokens" (tokens used today) and "Cost" below. If the cost is unknown it says "cost unknown".

**No runner connected**
- It says "Connect a runner to see its usage limit." with a "Connect in Settings" button that opens Settings → AI connection.
- Runner connection problems also show inside this widget.

**Usage elsewhere**
- The chat composer shows a limit bar for the current runner at the bottom right.
- Agent card → Overview → Details shows the turns and tokens for that agent.
- Subscription use counts against that subscription's limit; API key use is billed by the provider (see the Plan topic).`,
  },
};
