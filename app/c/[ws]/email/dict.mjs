// 메일 화면 사전 — {키: [ko, en]}, 접두사 email.(Lean Office src/pages/mail-i18n.js 원문을 Argo 말로 옮겼다).
// 공용 사전(app/i18n.jsx)에 합치기 전까지 이 화면은 tr(lang, key)로 직접 읽는다. 합칠 때는 이 객체를 DICT에 펼치면 된다.
export const EMAIL_DICT = {
  'email.title': ['메일', 'Mail'],
  'email.sample': ['샘플', 'Sample'],
  'email.sampleNote': ['실제 메일이 아닌 예시입니다. 계정을 연결하면 내 메일이 보입니다.', 'These are example messages, not your mail. Connect an account to see yours.'],
  // 메일함
  'email.inbox': ['받은편지함', 'Inbox'], 'email.unread': ['안 읽음', 'Unread'], 'email.starred': ['별표', 'Starred'], 'email.drafts': ['임시 보관함', 'Drafts'],
  'email.sent': ['보낸편지함', 'Sent'], 'email.archive': ['보관함', 'Archive'], 'email.trash': ['휴지통', 'Trash'], 'email.folders': ['메일함', 'Folders'],
  // 계정
  'email.accounts': ['계정', 'Accounts'], 'email.allAccounts': ['모든 계정', 'All accounts'], 'email.addAccount': ['계정 추가', 'Add account'],
  'email.work': ['회사', 'Work'], 'email.reconnect': ['다시 연결', 'Reconnect'], 'email.disconnect': ['연결 해제', 'Disconnect'],
  'email.expired': ['다시 연결해야 하는 계정이 있습니다', 'An account needs reconnecting'],
  'email.disconnectTitle': ['{addr} 연결을 해제할까요?', 'Disconnect {addr}?'],
  'email.disconnectBody': ['Google 쪽 권한도 함께 철회합니다. 메일은 Gmail에 그대로 남습니다.', 'Google access is revoked too. Your mail stays in Gmail.'],
  'email.disconnected': ['연결을 해제했습니다', 'Disconnected'],
  'email.connectTitle': ['메일 계정을 연결하세요', 'Connect a mail account'],
  'email.connectSub': ['Gmail·Google Workspace(회사 도메인) 계정을 Google 로그인과 권한 승인으로 연결합니다. 여러 계정을 함께 볼 수 있습니다.', 'Connect Gmail or Google Workspace (company domain) with Google sign-in and one approval. You can view several accounts together.'],
  'email.connectGoogle': ['Google로 연결', 'Connect with Google'],
  'email.connectNotReady': ['이 버전은 아직 메일 계정을 연결할 수 없습니다.', 'This version can’t connect mail accounts yet.'],
  'email.trySample': ['샘플로 둘러보기', 'Try with sample mail'],
  'email.connectFailed': ['연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'Could not connect. Please try again shortly.'],
  'email.connectWaiting': ['브라우저에서 Google 연결을 마치면 여기 목록이 바뀝니다.', 'Finish connecting in your browser — this list will update.'],
  // 목록
  'email.compose': ['새 메일', 'New mail'], 'email.search': ['메일 검색', 'Search mail'],
  'email.searchHelp': ['보낸 사람·제목·내용으로 찾습니다. from:이름, has:attachment 같은 Gmail 검색어도 됩니다.', 'Searches sender, subject and text. Gmail terms like from:name or has:attachment work too.'],
  'email.clearSearch': ['검색 지우기', 'Clear search'], 'email.searching': ['검색하는 중…', 'Searching…'], 'email.results': ['검색 결과 {n}통', '{n} results'],
  'email.noResults': ['찾는 메일이 없습니다', 'No matching mail'], 'email.searchSome': ['일부 계정에서는 찾지 못했습니다', 'Some accounts could not be searched'],
  'email.refresh': ['새로고침', 'Refresh'], 'email.checked': ['{when} 확인함', 'Checked {when}'], 'email.more': ['더 보기', 'Load more'], 'email.loadingMore': ['불러오는 중…', 'Loading…'],
  'email.empty': ['메일이 없습니다', 'No messages'], 'email.loading': ['메일을 불러오는 중…', 'Loading mail…'],
  'email.someFail': ['메일 계정 {n}개에서 메일을 받지 못했습니다', "Couldn't get mail from {n} account(s)"], 'email.retry': ['다시 시도', 'Try again'],
  'email.wait': ['요청이 많아 잠시 쉬는 중입니다 — {n}초 뒤에 다시 받을 수 있습니다', 'Gmail asked us to slow down — try again in {n}s'],
  'email.selectAll': ['전체 선택', 'Select all'], 'email.selectNone': ['선택 해제', 'Clear selection'], 'email.pickOne': ['선택: {subject}', 'Select: {subject}'],
  'email.picked': ['{n}개 선택', '{n} selected'],
  'email.markRead': ['읽음으로', 'Mark read'], 'email.markUnread': ['안 읽음으로', 'Mark unread'],
  'email.star': ['별표', 'Star'], 'email.unstar': ['별표 빼기', 'Remove star'],
  'email.archiveIt': ['보관', 'Archive'], 'email.archived': ['보관했습니다', 'Archived'], 'email.archivedN': ['메일 {n}개를 보관했습니다', 'Archived {n} emails'],
  'email.trashIt': ['휴지통으로', 'Move to trash'], 'email.trashed': ['휴지통으로 옮겼습니다', 'Moved to trash'], 'email.trashedN': ['메일 {n}개를 휴지통으로 옮겼습니다', 'Moved {n} emails to trash'],
  'email.restore': ['휴지통에서 꺼내기', 'Restore'], 'email.restored': ['{box}(으)로 꺼냈습니다', 'Moved to {box}'], 'email.restoredN': ['메일 {n}개를 휴지통에서 꺼냈습니다', 'Restored {n} emails'],
  'email.undo': ['되돌리기', 'Undo'],
  'email.trashNote': ['휴지통의 메일은 30일이 지나면 Gmail이 완전히 지웁니다', 'Gmail permanently deletes mail in Trash after 30 days'],
  'email.emptyTrash': ['휴지통 비우기', 'Empty trash'], 'email.purge': ['영구 삭제', 'Delete forever'],
  'email.purgeTitle': ['메일 {n}통을 영구 삭제할까요?', 'Delete {n} emails forever?'], 'email.purgeAllTitle': ['휴지통을 비울까요?', 'Empty the trash?'],
  'email.purgeBody': ['되돌릴 수 없습니다. {list}', 'This cannot be undone. {list}'], 'email.purged': ['메일 {n}통을 영구 삭제했습니다', 'Deleted {n} emails forever'],
  'email.purgeFailed': ['지우지 못했습니다', 'Could not delete'], 'email.purgeCount': ['{addr} {n}통', '{addr}: {n}'],
  'email.draftBadge': ['임시 보관', 'Draft'], 'email.toNone': ['(받는 사람 없음)', '(no recipient)'], 'email.toLine': ['받는 사람: {to}', 'To: {to}'],
  // 읽기
  'email.select': ['메일을 고르세요', 'Select a message'], 'email.back': ['목록', 'Back'],
  'email.noSubject': ['(제목 없음)', '(no subject)'], 'email.from': ['보낸 사람', 'From'], 'email.to': ['받는 사람', 'To'], 'email.cc': ['참조', 'Cc'],
  'email.dateLabel': ['날짜', 'Date'], 'email.subject': ['제목', 'Subject'],
  'email.reply': ['답장', 'Reply'], 'email.replyAll': ['전체 회신', 'Reply all'], 'email.forward': ['전달', 'Forward'],
  'email.edit': ['고치기', 'Edit'], 'email.send': ['보내기', 'Send'], 'email.deleteDraft': ['삭제', 'Delete'],
  'email.deleteDraftTitle': ['이 임시 보관 메일을 지울까요?', 'Delete this draft?'], 'email.deleteDraftBody': ['Gmail 임시 보관함에서도 지워지고 되돌릴 수 없습니다.', 'It is removed from Gmail drafts too and cannot be undone.'],
  'email.draftDeleted': ['임시 보관 메일을 지웠습니다', 'Draft deleted'],
  'email.sendDraftTitle': ['이 메일을 지금 보낼까요?', 'Send this email now?'],
  'email.readFailed': ['메일을 불러오지 못했습니다', 'Could not load this message'],
  'email.readExpired': ['계정 연결이 만료됐습니다 — 다시 연결해 주세요', 'This account’s connection expired — please reconnect'],
  'email.readGone': ['이 메일은 Gmail에서 지워졌거나 옮겨졌습니다', 'This email was deleted or moved in Gmail'],
  'email.imagesHeld': ['이 메일의 그림을 막아 두었습니다', 'Images in this email are hidden'], 'email.showImages': ['그림 보기', 'Show images'],
  'email.thread': ['대화 {n}통', '{n} in conversation'], 'email.more2': ['더 보기', 'More'],
  'email.failed': ['처리하지 못했습니다. 잠시 뒤 다시 해 주세요.', 'Something went wrong. Please try again shortly.'],
  // 작성
  'email.fromAccount': ['보내는 계정', 'From'], 'email.addCc': ['참조 추가', 'Add Cc'], 'email.placeholder': ['내용을 쓰세요', 'Write your message'],
  'email.attach': ['파일 첨부', 'Attach files'], 'email.remove': ['{name} 빼기', 'Remove {name}'], 'email.original': ['원문 첨부', 'Original'],
  'email.attachHint': ['첨부는 합쳐서 3MB까지 보낼 수 있습니다', 'Attachments can total up to 3MB'], 'email.overCap': ['3MB를 넘는 파일 {n}개는 보내지 않습니다 — 빼 주세요', '{n} file(s) over the 3MB total won’t be sent — remove them'],
  'email.quote': ['원문', 'Original message'], 'email.quoteHide': ['원문 빼기', 'Remove original'], 'email.quoteShow': ['원문 넣기', 'Add original'], 'email.quoteLoading': ['원문을 불러오는 중…', 'Loading the original…'],
  'email.saving': ['저장 중…', 'Saving…'], 'email.savedAt': ['임시 보관함에 저장됨 · {time}', 'Saved to Drafts · {time}'], 'email.saveFailed': ['저장하지 못했습니다', 'Couldn’t save'],
  'email.closedSaved': ['임시 보관함에 저장했습니다', 'Saved to Drafts'],
  'email.discard': ['버리기', 'Discard'], 'email.discardTitle': ['이 메일을 버릴까요?', 'Discard this email?'], 'email.discardBody': ['임시 보관함의 초안도 지워지고 되돌릴 수 없습니다.', 'The draft in Drafts is deleted too and cannot be undone.'], 'email.discarded': ['메일을 버렸습니다', 'Discarded'],
  'email.confirmTitle': ['이대로 보낼까요?', 'Send this email?'], 'email.sumTo': ['받는 사람 {n}명', '{n} recipient(s)'], 'email.sumCc': ['참조 {n}명', '{n} Cc'], 'email.sumAtt': ['첨부 {n}개', '{n} attachment(s)'], 'email.sumNoAtt': ['첨부 없음', 'No attachments'],
  'email.backEdit': ['돌아가기', 'Back'], 'email.sending': ['보내는 중…', 'Sending…'], 'email.sentOk': ['보냈습니다', 'Sent'], 'email.sendFailed': ['보내지 못했습니다 — 내용은 그대로 있습니다', 'Could not send — your message is kept'],
  'email.needTo': ['받는 사람을 넣어 주세요', 'Add a recipient'], 'email.badTo': ['받는 사람 주소를 확인해 주세요', 'Check the recipient address'], 'email.needBody': ['내용을 써 주세요', 'Write a message'],
  'email.noAccount': ['보낼 계정이 없습니다 — 먼저 연결하세요', 'No account to send from — connect one first'],
  'email.close': ['닫기', 'Close'], 'email.cancel': ['취소', 'Cancel'],
  // 보내는 메일 안의 글(인용·전달 머리·날짜)
  'email.wrote': ['{date} {who} 님이 작성:', 'On {date}, {who} wrote:'], 'email.fwdHead': ['---------- 전달된 메일 ----------', '---------- Forwarded message ----------'],
  'email.dateFmt': ['{y}년 {m}월 {d}일 ({wd}) {ap} {h}:{mi}', '{wd}, {mon} {d}, {y}, {h}:{mi} {ap}'],
  'email.weekdays': ['일,월,화,수,목,금,토', 'Sun,Mon,Tue,Wed,Thu,Fri,Sat'], 'email.ampm': ['오전,오후', 'AM,PM'],
  'email.months': ['1,2,3,4,5,6,7,8,9,10,11,12', 'Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec'],
  'email.me': ['나', 'Me'],
};

/** 사전 글 하나 — lang('ko'|'en'), {이름} 자리 채우기 */
export function tr(lang, key, vars) {
  let s = EMAIL_DICT[key]?.[lang === 'en' ? 1 : 0] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
