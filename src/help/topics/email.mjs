// 메일 화면 — 왼쪽 레일 「메일」(구글 계정 메일, 쪽지함과 다르다). 계정 연결·여러 계정, 메일함, 검색, 단축키, 쓰기·임시 보관·첨부, 보내기 확인. 화면: app/c/[ws]/email/(문구 사전 email/dict.mjs).
export default {
  id: 'email',
  ko: {
    title: '메일 — 구글 계정 메일 읽고 쓰기',
    keywords: ['메일', '이메일', 'Gmail', '지메일', '구글 메일', 'Google로 연결', '계정 추가', '받은편지함', '새 메일', '답장', '보내기 확인', '임시 보관함', '메일 검색'],
    body: `메일은 구글 계정(Gmail·Google Workspace)의 메일을 아르고 안에서 읽고 쓰는 화면입니다. 왼쪽 레일의 "메일"(봉투 아이콘)에서 엽니다. 에이전트끼리 주고받는 쪽지함과는 다른 화면입니다.

**계정 연결**
- 처음에는 "Google로 연결"을 누르고 브라우저에서 구글 로그인을 마칩니다. 연결 전에 "샘플로 둘러보기"로 화면을 미리 볼 수 있습니다.
- 여러 계정을 함께 연결할 수 있습니다. 계정 목록에서 "모든 계정"을 고르면 함께 보고, "계정 추가"로 더 붙입니다.
- 캘린더용으로만 연결한 계정은 "메일 권한 추가"로 메일 권한을 더합니다. 로그인이 끝난 계정은 "다시 연결"합니다.
- "연결 해제"는 구글 쪽 권한도 함께 철회합니다. 메일은 Gmail에 그대로 남습니다.

**메일함**
- 받은편지함·안 읽음·별표·임시 보관함·보낸편지함·보관함·휴지통.
- 휴지통의 메일은 30일이 지나면 Gmail이 완전히 지웁니다. "휴지통 비우기"와 "영구 삭제"도 있습니다.
- "메일 검색"에는 Gmail 검색어(from:, has:attachment 등)를 그대로 씁니다.
- 화면이 보이는 동안 30초마다 새 메일을 확인합니다.
- 단축키: j/k 위아래 이동, e 보관, r 답장, s 별표, # 휴지통으로, / 검색.

**쓰기**
- "새 메일"로 씁니다. 읽는 메일에서는 "답장"·"전체 회신"·"전달", 임시 보관 메일은 "고치기"를 누릅니다.
- 쓰는 내용은 Gmail 임시 보관함에 저절로 저장됩니다("임시 보관함에 저장됨 · 시각").
- 첨부는 합쳐서 3MB까지 보낼 수 있습니다.
- ⌘(윈도우 Ctrl)+Enter로도 보냅니다.

**보내기 확인**
- "보내기"를 누를 때마다 한 번 더 확인합니다.
- 데스크톱 앱에서는 운영체제 확인 창이 뜨고, 거기서 승인해야 나갑니다.
- 브라우저에서는 "이대로 보낼까요?" 창에 받는 사람·참조·첨부 수가 보이고, "보내기"를 한 번 더 눌러야 나갑니다.
- 임시 보관 메일 보내기와 영구 삭제도 같은 확인을 거칩니다.
- 보내지 못하면 "보내지 못했습니다 — 내용은 그대로 있습니다"가 보이고 쓰던 글은 남습니다.`,
  },
  en: {
    title: 'Mail — read and write Google account email',
    keywords: ['mail', 'email', 'Gmail', 'Google mail', 'connect with Google', 'add account', 'inbox', 'new mail', 'reply', 'send confirmation', 'drafts', 'search mail'],
    body: `Mail lets you read and write email from your Google account (Gmail, Google Workspace) inside Argo. Open it from "Mail" (envelope icon) in the left rail. It is a different screen from the Mailbox that agents use for notes.

**Connecting an account**
- First press "Connect with Google" and finish the Google sign-in in your browser. Before connecting, "Try with sample mail" previews the screen.
- You can connect several accounts. Choose "All accounts" in the account list to see them together, and "Add account" to add more.
- For an account connected only for the calendar, "Add mail access" adds mail permission. An account whose sign-in ended needs "Reconnect".
- "Disconnect" revokes the Google access too. Your mail stays in Gmail.

**Folders**
- Inbox, Unread, Starred, Drafts, Sent, Archive, Trash.
- Gmail permanently deletes mail in Trash after 30 days. "Empty trash" and "Delete forever" are also available.
- "Search mail" takes Gmail search terms (from:, has:attachment, and so on).
- While the screen is visible it checks for new mail every 30 seconds.
- Shortcuts: j/k move, e archive, r reply, s star, # move to trash, / search.

**Writing**
- "New mail" starts a message. On an open message use "Reply", "Reply all" or "Forward"; on a draft use "Edit".
- What you write is saved to Gmail Drafts automatically ("Saved to Drafts · time").
- Attachments can total up to 3MB.
- ⌘ (Ctrl on Windows) + Enter also sends.

**Send confirmation**
- Every "Send" is confirmed once more.
- In the desktop app, an operating-system confirmation window appears; the mail goes out only after you approve there.
- In a browser, a "Send this email?" window shows the recipient, Cc and attachment counts, and you press "Send" once more.
- Sending a draft and deleting forever go through the same confirmation.
- If sending fails, "Could not send — your message is kept" appears and your text stays.`,
  },
};
