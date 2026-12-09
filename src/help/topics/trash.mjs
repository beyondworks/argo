// 휴지통 — 사이드바 아래 「휴지통」(지운 대화 수) → 설정 › 기기·데이터의 휴지통 카드. 복구·영구 삭제. 화면: app/c/[ws]/layout.jsx·settings/page.jsx TrashCard.
export default {
  id: 'trash',
  ko: {
    title: '휴지통 — 지운 대화 복구와 영구 삭제',
    keywords: ['휴지통', '지운 대화', '삭제한 대화', '대화 복구', '복구', '영구 삭제', '되살리기', '보관함', '삭제(보관)'],
    body: `휴지통에는 지운 대화가 모입니다. 사이드바 맨 아래 "휴지통"을 누르면 열립니다. 지운 대화가 있으면 그 수가 오른쪽에 보입니다.

**어디에 있나**
- 사이드바 "휴지통"은 설정 → "기기·데이터" 탭의 "휴지통" 카드로 바로 갑니다.

**대화가 휴지통에 들어가는 때**
- 에이전트 대화 왼쪽 "대화 세션"에서 지난 대화의 "삭제(보관)"를 누르면 그 대화가 휴지통으로 옮겨집니다.

**휴지통 카드**
- 제목 옆에 들어 있는 수가 보입니다. 줄마다 대화 제목, 에이전트, 날짜, 메시지 수가 있습니다.
- "복구": 그 대화를 되돌립니다.
- "영구 삭제": "이 대화를 영구히 삭제할까요? 복구할 수 없습니다." 확인 뒤 완전히 지웁니다.
- 비어 있으면 "휴지통이 비어 있습니다."가 보입니다.
- "휴지통을 불러오지 못했습니다 — 비어 있는 것은 아니에요."가 보이면 다시 시도합니다.

**휴지통에 없는 것**
- 지운 에이전트는 휴지통이 아니라 보관함으로 옮겨집니다. 목록에서 잠시 치운 에이전트는 사이드바 "보관된 에이전트"에서 "꺼내기"로 되돌립니다(에이전트 메뉴 도움말).
- 삭제한 회사는 설정 → 위험 구역의 삭제한 회사 목록이나 홈의 "삭제한 회사 n개 · 되돌리기"에서 되돌립니다.
- 메일 화면의 휴지통은 Gmail의 휴지통이고, 이 휴지통과 다릅니다.`,
  },
  en: {
    title: 'Trash — restore or permanently delete deleted chats',
    keywords: ['trash', 'deleted chats', 'deleted conversations', 'restore chat', 'restore', 'delete forever', 'recover', 'archive', 'delete session'],
    body: `The Trash holds deleted conversations. Press "Trash" at the bottom of the sidebar to open it. When there are deleted chats, their count shows on the right.

**Where it is**
- "Trash" in the sidebar goes straight to the "Trash" card in Settings → "Devices & data".

**How a chat gets there**
- In an agent chat, press "Delete" on a past chat in "Sessions" on the left, and that chat moves to the Trash.

**The Trash card**
- The count shows next to the title. Each row has the chat title, the agent, the date and the message count.
- "Restore": brings that chat back.
- "Delete forever": after "Permanently delete this conversation? This cannot be undone.", it is removed for good.
- When empty it says "The trash is empty."
- If it says "Could not load the trash — it is not necessarily empty.", try again.

**What is not in the Trash**
- Deleted agents go to the archive, not the Trash. Agents you only put away are under "Archived agents" in the sidebar; press "Restore" there (see the Agent menu topic).
- Deleted companies are restored from the deleted-companies list in Settings → Danger zone, or "{n} deleted · Restore" on the home screen.
- The Trash on the Mail screen is Gmail's trash and is separate from this one.`,
  },
};
