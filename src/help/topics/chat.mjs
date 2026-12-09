// 도움말 — 에이전트와의 1:1 대화: 입력창 아래 줄(첨부·작업 폴더·권한·한도·모델·러너), / 명령, @ 세션 메시지, 인용, 진행·중단·대기열·바로 보내기, 실패·대체·다시 보내기, 새 대화·대화 세션·휴지통, 상단 패널·카드·새 대화·듀얼 세션
export default {
  id: 'chat',
  ko: {
    title: '에이전트와 1:1 대화',
    keywords: ['대화', '채팅', '새 대화', '대화 세션', '첨부', '파일 올리기', '중단', '대기열', '바로 보내기', '다시 보내기', '인용', '작업 폴더', '모델', '러너', '권한 모드', '패널', '답변 복사'],
    body: `사이드바에서 에이전트를 누르면 1:1 대화가 열립니다. 대화는 새로 고침이나 다른 기기에서도 이어집니다.

**위쪽(상단바)**
- 에이전트 직무와 "세션 이어가는 중"/"새 세션" 표시가 보입니다.
- "패널": 작업 탭에서 이 에이전트의 진행 중·최근 작업을, 파일 탭에서 주고받은 파일을 봅니다.
- "카드": 에이전트 카드를 엽니다(에이전트 영입과 카드 도움말).
- "새 대화": 지금 대화를 왼쪽 "대화 세션"에 넣고 빈 대화를 엽니다. 답변 중이거나 대화가 비었으면 눌리지 않습니다.
- "듀얼 세션 ▾": 다른 에이전트를 골라 지금 화면 옆에 나란히 엽니다(듀얼 세션 도움말).

**보내기**
- Enter는 보내기, Shift+Enter는 줄바꿈입니다. 입력창이 비었을 때 ↑로 이전 지시를 불러옵니다.
- /로 시작하면 명령 목록이 열립니다: /new(새 대화)·/card(카드)·/panel(패널)·/memory·/room·/deck, 설치한 스킬, 직접 등록한 별칭. 목록 아래 "별칭 등록"으로 자주 쓰는 지시를 /명령으로 저장합니다.
- 맨 앞에 @를 쓰면 "세션 메시지 보낼 에이전트" 목록이 열립니다. "@이름 내용"은 그 에이전트가 이어 가던 대화에 들어가고, 답은 이 방에 돌아옵니다(쪽지함·위임·세션 메시지 도움말).

**입력창 아래 줄(왼쪽부터)**
- 클립(파일 첨부): 클립 단추·붙여넣기·끌어다 놓기로 넣습니다. 파일 하나에 10MB까지, 한 번에 8개까지입니다. 올리는 중에는 보낼 수 없습니다.
- 작업 폴더: 폴더를 고르면 입력창 위에 고정 줄이 생기고, 매 턴 "지금 일할 폴더"로 전달됩니다. ✕("폴더 고정 해제")로 뺍니다. 고정은 이 기기에만 남습니다.
- 권한: 이 에이전트의 "권한 모드" — "회사 설정 따름"·"승인 받기"·"전체 권한"(결재 도움말).
- 오른쪽: 사용 한도 막대(구독 러너), "모델", "러너". 모델은 "기본" 또는 지금 러너의 모델, 러너는 "자동 — 첫 연결 러너" 또는 연결한 러너를 고릅니다. 연결 안 된 러너는 흐리게 보이고 "연결하기 →"로 설정에 갑니다. 고르면 바로 저장되고 다음 턴부터 적용됩니다.
- 답변 중에는 첨부 단추·권한·모델·러너가 잠깁니다.

**인용**
- 답의 글을 드래그하면 "인용" 단추가 뜹니다. 한마디를 적고(비워도 됨) "쌓기"를 누르면 입력창 위 "보낼 인용"에 쌓입니다(최대 12개).
- 보낼 때 "아래 인용한 부분에 대해:"와 함께 지시에 붙어 나갑니다. "인용 빼기"로 하나씩 뺍니다.

**답변 중**
- 진행 카드에 단계(예: 기억을 살피는 중, 명령 실행 중)와 경과 시간이 보입니다. "중단"을 누르거나 "멈춰"·"중지"·"그만"·"stop"만 보내면 멈춥니다.
- 답변 중에도 입력할 수 있습니다. 보낸 글은 "대기 중 n건"으로 쌓였다가 답이 성공하면 차례로 나갑니다. 실패하거나 중단되면 자동 전송이 멈추고 "지금 보내기"를 눌러야 나갑니다. 대기열은 이 기기에만 남습니다.
- 대기열의 "바로 보내기"는 답변을 멈추지 않고 지금 일하는 에이전트에게 말을 끼워 넣습니다. 끼워 넣을 수 없으면 대기열에 남겼다가 답이 끝난 뒤 보냅니다.

**답 아래**
- "답변 복사", "이 차례 복사 (질문과 답변)", 러너·모델·시간·토큰이 보입니다.
- 답이 기억에 남으면 "기억에 기록됨" 칩이 붙고, 누르면 기억 화면의 그 문서로 갑니다.
- 같은 지적이 두 번 반복되면 "회사 규칙으로 기억할까요?"가 뜹니다. "규칙으로 기억"을 누르면 다음부터 따릅니다.

**실패했을 때**
- 실패한 지시는 대화에 흐리게 남고, 아래에 이유와 "다시 보내기"가 나옵니다.
- 연결된 러너가 없으면 "AI 연결 열기" 단추가 보입니다.
- 지정 러너를 못 쓰면 다른 연결 러너가 대신 답하고 "…이(가) 대신 답했습니다"로 알립니다.
- 에이전트끼리 일 넘기기에는 켜고 끄는 제한이 없습니다. 한 번의 지시에서 이어지는 에이전트 턴이 너무 길어지면 안전하게 멈추고, 「계속」이라고 보내면 이어 갑니다.

**대화 세션과 휴지통**
- 왼쪽 "대화 세션"에 "현재 대화"와 지난 대화가 쌓입니다. 지난 대화는 읽기 전용으로 열리고, "이 대화 이어가기"로 다시 활성으로 바꾸거나 "현재 대화로" 돌아갑니다.
- 지난 대화는 고정·이름 바꾸기("대화명 편집")·"삭제(보관)"가 됩니다. 지운 대화는 휴지통으로 가고, 사이드바 "휴지통"에서 복구합니다(휴지통 도움말).
- 대화가 길어지면 앞부분을 요약해 이어 가고 "앞 대화를 요약해 이어 갑니다" 줄이 남습니다. 60건 이상이면 "새 대화로 아끼기" 안내도 나옵니다. 회사 기억은 그대로라 새 대화에서도 앞 내용을 찾아 씁니다.`,
  },
  en: {
    title: 'One-on-one chat with an agent',
    keywords: ['chat', 'conversation', 'new chat', 'sessions', 'attach', 'upload file', 'stop', 'queue', 'send now', 'resend', 'quote', 'work folder', 'model', 'runner', 'permission mode', 'panel', 'copy answer'],
    body: `Click an agent in the sidebar to open a one-on-one chat. The chat continues after a refresh and on other devices.

**Top (top bar)**
- Shows the agent's role and "Session ongoing" / "New session".
- "Panel": the Tasks tab shows this agent's running and recent work; the Files tab lists files exchanged.
- "Card": opens the agent card (see the Hire agents and agent card topic).
- "New chat": files the current chat into "Sessions" on the left and opens a blank one. Disabled while the agent replies or when the chat is empty.
- "Dual session ▾": pick another agent to open it beside the current screen (see the Dual session topic).

**Sending**
- Enter sends, Shift+Enter adds a line. With an empty input, ↑ recalls earlier instructions.
- Typing / opens the command list: /new, /card, /panel, /memory, /room, /deck, your installed skills, and aliases you registered. "Register alias" at the bottom of the list saves a frequent prompt as a /command.
- Typing @ at the very start opens "Send a session message to". "@name message" goes into that agent's ongoing conversation, and the reply comes back here (see the Mailbox, delegation and session messages topic).

**The row under the composer (left to right)**
- Clip (Attach files): attach with the clip button, paste, or drag and drop. Up to 10MB per file and 8 files at a time. You cannot send while files are uploading.
- Work folder: pick a folder and a pinned row appears above the composer; it is passed to the agent as "work here now" on every turn. Remove it with ✕ ("Unpin folder"). The pin stays on this device only.
- Permission: this agent's "Permission mode" — "Follow company setting", "Ask for approval" or "Full access" (see the Approvals topic).
- On the right: the usage limit bar (subscription runners), "Model" and "Runner". Model is "Default" or one of the current runner's models; Runner is "Auto — first connected runner" or a connected runner. Runners that are not connected are dimmed with a "Connect →" link to Settings. A choice saves right away and applies from the next turn.
- While the agent replies, the attach button, permission, model and runner are locked.

**Quote**
- Select text in a reply and a "Quote" button appears. Add a note (optional) and press "Add" to stack it in "Quotes to send" above the composer (up to 12).
- They go out with your message, prefixed by "About the quoted parts below:". "Remove quote" drops one.

**While the agent replies**
- The progress card shows the stage (e.g. checking memory, running a command) and elapsed time. Press "Stop", or send only "stop" (or 멈춰, 중지, 그만), to stop it.
- You can keep typing. Messages pile up as "{n} queued" and go out in order once the reply succeeds. If the reply fails or is stopped, automatic sending pauses until you press "Send now". The queue stays on this device only.
- "Send now" on a queued line slips it to the working agent without stopping the reply. If that is not possible, it stays queued and is sent after the reply.

**Under a reply**
- "Copy answer", "Copy this turn (question and answer)", and the runner, model, time and tokens.
- A reply saved to memory gets a "Recorded in memory" chip that opens the document in Memory.
- When the same correction comes up twice, you are asked "make it a company rule?". "Remember as rule" makes agents follow it from then on.

**When something fails**
- A failed instruction stays in the chat, dimmed, with the reason and "Resend" below it.
- If no runner is connected, an "Open AI connections" button appears.
- If the assigned runner can't be used, another connected runner answers and a note says it "answered instead".
- There is no switch limiting hand-offs between agents. If the chain of agent turns from one instruction gets too long, it stops safely; say "continue" to go on.

**Sessions and Trash**
- "Sessions" on the left lists "Current chat" and past chats. Past chats open read only; "Continue this conversation" makes one active again, or "Back to current" returns.
- Past chats can be pinned, renamed ("Rename") or deleted ("Delete"). Deleted chats go to the Trash; restore them from "Trash" in the sidebar (see the Trash topic).
- When a chat gets long, the earlier part is summarized and an "Earlier conversation was summarized to continue" line appears. At 60 messages or more you also see a "Save with a fresh chat" hint. Company memory stays, so a new chat can still find earlier context.`,
  },
};
