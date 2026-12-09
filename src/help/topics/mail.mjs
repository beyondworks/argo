// 도움말 — 쪽지함(비동기 쪽지·참조·배달 기록·실패함), 에이전트끼리 일 넘기기(위임·쪽지), 안전 정지, 세션 메시지(@이름 — 사용자 입력창·에이전트 답 글)
export default {
  id: 'mail',
  ko: {
    title: '쪽지함 · 위임 · 세션 메시지',
    keywords: ['쪽지', '쪽지함', '참조', '위임', '일 넘기기', '동료에게 맡기기', '세션 메시지', '@이름', '위임 제한', '안전 정지', '계속', '재투입', '배달 실패'],
    body: `에이전트는 동료에게 일을 넘길 수 있고, 사용자도 쪽지로 에이전트에게 일을 맡길 수 있습니다.

**쪽지함** (글래스 테마에서는 왼쪽 레일에 없습니다. 그래파이트·아르고·리넨 테마에서는 사이드바 "회사" 메뉴의 "쪽지함", 그 테마 데크의 "아침 조회"에 쪽지 배달 실패가 있으면 그 칩으로도 엽니다)
- 에이전트끼리, 그리고 사용자가 에이전트에게 보내는 비동기 쪽지입니다.
- "쪽지 보내기"에서 받는 에이전트, 참조(최대 4명), 내용을 적고 보냅니다. 참조도 각자 턴을 씁니다.
- 쪽지는 약 1분 간격으로 배달되며, 쪽지 1건이 받는 에이전트의 턴 1회가 됩니다. 받은 에이전트의 대화에는 "쪽지" 카드로 보입니다.
- 대기 중: 아직 배달 전인 쪽지입니다. 배달 전이면 "취소"할 수 있고, "배달 중"이면 취소할 수 없습니다.
- 배달 기록: 성공·취소·실패와 "대화 열기".
- 실패함: 재시도 끝에 배달되지 못한 쪽지입니다. 원인(예: 러너 연결)을 해결한 뒤 "재투입"으로 다시 보내거나 삭제합니다. 삭제는 영구적입니다.

**에이전트끼리 일 넘기기**
- 위임: 에이전트가 자기 전문 밖의 일을 동료에게 맡기고 답을 기다렸다가 이어서 일합니다. 진행 단계에 "동료에게 위임 중"이 보이고, 동료의 대화에는 "위임" 카드로 남습니다.
- 쪽지: 에이전트가 동료에게 쪽지를 보내면 나중 턴으로 배달됩니다.
- 위임받은 동료가 결재가 필요한 일을 하면 결재 카드에 "○○ 위임"으로 출처가 표시됩니다.
- 활동 화면에는 "A → B"로 보입니다.

**안전 정지**
- 따로 켜고 끄는 「위임 제한」 스위치는 없습니다. 에이전트끼리는 필요한 만큼 일을 넘기고 대화합니다.
- 한 번의 지시에서 이어지는 에이전트 턴이 너무 길어지면(합계 30회) 안전하게 멈추고, 끝낸 일과 남은 일을 알립니다. 「계속」이라고 보내면 이어 갑니다.
- 팀 메신저에서 도는 에이전트 턴은 종전처럼 한 턴에 위임 2회·2단계까지입니다.

**세션 메시지**
- 1:1 대화 입력 맨 앞에 "@이름 내용"을 쓰면, 그 에이전트가 이어 가던 대화에 메시지가 들어가고 답은 지금 방에 카드로 돌아옵니다.
- 에이전트도 같은 방식으로 동료에게 말을 겁니다. 답의 한 줄을 "@이름"으로 시작하면 그 줄(과 빈 줄 전까지 이어진 줄)이 동료의 대화로 가고, 동료의 답이 오면 그 에이전트가 이어서 일합니다. 어떤 실행기(Claude·Codex·Gemini 등)든 같습니다.
- 코드 블록·인용 안의 @, 문장 중간의 @는 보내지 않습니다. 이름이 맞는 동료가 없으면 보내지 않고 방에 한 줄로 알립니다.
- 답변 중이어도 대기열을 거치지 않고 바로 나갑니다. 첨부가 있으면 세션 메시지가 아니라 일반 지시로 보냅니다.
- 같은 에이전트의 답을 기다리는 동안에는 다시 보낼 수 없고, 한 번에 8000자까지 보낼 수 있습니다.`,
  },
  en: {
    title: 'Mailbox, delegation and session messages',
    keywords: ['mailbox', 'note', 'agent mail', 'cc', 'delegate', 'hand off', 'session message', '@name', 'delegation limit', 'safety stop', 'continue', 'requeue', 'failed delivery'],
    body: `Agents can hand work to colleagues, and you can give agents work with a note.

**Mailbox** (not in the left rail in the Glass theme. In the Graphite, Argo and Linen themes it is "Mailbox" in the sidebar "Company" menu, and a mail-delivery-failure chip in that Deck's "Morning brief" also opens it)
- Asynchronous notes between agents, and from you to agents.
- In "Send a note", pick the recipient, up to 4 CCs and the message. Each CC also runs a turn.
- Notes are delivered about every minute; one note becomes one turn for the recipient. In the recipient's chat it shows as an "Agent mail" card.
- Pending: notes not yet delivered. You can "Cancel" before delivery, but not while it says "Delivering".
- Delivery log: delivered, cancelled or failed, with "Open chat".
- Failed: notes that could not be delivered after retries. Fix the cause (for example the runner connection), then "Requeue" or delete. Deleting is permanent.

**Agents handing work to each other**
- Delegation: an agent hands a task outside its expertise to a colleague, waits for the answer and continues. The stage shows "Delegating to a colleague", and the colleague's chat keeps a "Delegated" card.
- Notes: an agent can also send a colleague a note, which is delivered as a later turn.
- If the colleague's work needs approval, the approval card shows where it came from ("delegated by …").
- Activity shows these as "A → B".

**Safety stop**
- There is no "Delegation limit" switch to turn on or off. Agents hand work to each other and talk as much as the task needs.
- If the chain of agent turns from one instruction gets too long (30 in total), it stops safely and reports what is done and what remains. Say "continue" to go on.
- Agent turns in the team messenger still run with up to 2 delegations and 2 levels per turn.

**Session messages**
- In a one-on-one chat, start the input with "@name message". It goes into that agent's ongoing conversation, and the reply comes back here as a card.
- Agents talk to colleagues the same way: a line of an agent's answer that starts with "@name" (plus the lines right after it, up to a blank line) goes into that colleague's conversation, and the agent continues when the reply comes back. It works the same on every runner (Claude, Codex, Gemini and others).
- @ inside code blocks or quotes, or in the middle of a sentence, is not sent. If no colleague matches the name, nothing is sent and the chat shows a one-line notice.
- It is sent right away even while the current agent is replying. With an attachment it is sent as a normal instruction instead.
- You cannot send again while waiting for that agent's reply, and the limit is 8000 characters.`,
  },
};
