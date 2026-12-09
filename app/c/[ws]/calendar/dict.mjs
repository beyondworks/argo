// 캘린더 화면 사전 { 키: [ko, en] } — Lean Office src/calendar/calendar-i18n.js 문구를 그대로 쓰고(조직·거래처·할 일·참석자 문구는 뺐다), Argo 것(연결·샘플·캘린더 구분)을 더했다.
// app/i18n.jsx 사전에 합치면 page.jsx의 calT가 전역 t로 넘어간다(합치기 전에는 이 사전에서 직접 읽는다).
export const CAL_DICT = {
  'cal.rail': ['캘린더 목록', 'Calendars panel'], 'cal.create': ['만들기', 'Create'], 'cal.today': ['오늘', 'Today'], 'cal.prev': ['이전', 'Previous'], 'cal.next': ['다음', 'Next'],
  'cal.prevMonth': ['이전 달', 'Previous month'], 'cal.nextMonth': ['다음 달', 'Next month'], 'cal.loading': ['불러오는 중…', 'Loading…'], 'cal.retry': ['다시 시도', 'Retry'],
  'cal.view': ['보기', 'View'], 'cal.v.month': ['월', 'Month'], 'cal.v.week': ['주', 'Week'], 'cal.v.day': ['일', 'Day'], 'cal.v.list': ['목록', 'List'],
  'cal.colorBy': ['색', 'Color'], 'cal.c.calendar': ['캘린더', 'Calendar'], 'cal.c.category': ['분류', 'Category'], 'cal.c.agent': ['에이전트', 'Agent'],
  'cal.calendars': ['캘린더', 'Calendars'], 'cal.overlays': ['함께 보기', 'Also show'], 'cal.cal.local': ['내 일정', 'My calendar'], 'cal.holidays': ['공휴일', 'Holidays'],
  'cal.allDay': ['종일', 'All day'], 'cal.more': ['+{n}개 더', '+{n} more'], 'cal.nItems': ['{n}건', '{n} items'],
  'cal.dayEmpty': ['이날 일정이 없습니다', 'Nothing on this day'], 'cal.listEmpty': ['이 기간에 일정이 없습니다', 'No events in this period'],
  'cal.quick': ['새 일정', 'New event'], 'cal.new': ['새 일정', 'New event'], 'cal.edit': ['일정 수정', 'Edit event'], 'cal.view.title': ['일정', 'Event'],
  'cal.details': ['자세히', 'More options'], 'cal.save': ['저장', 'Save'], 'cal.cancel': ['취소', 'Cancel'], 'cal.close': ['닫기', 'Close'], 'cal.delete': ['삭제', 'Delete'],
  'cal.saved': ['일정을 저장했습니다', 'Event saved'], 'cal.moved': ['일정을 옮겼습니다', 'Event moved'], 'cal.deleted': ['일정을 삭제했습니다', 'Event deleted'], 'cal.undo': ['되돌리기', 'Undo'],
  'cal.titleHint': ['제목 추가', 'Add title'], 'cal.categoryHint': ['예: 회의·영업·출장', 'e.g. Meeting, Sales, Trip'],
  'cal.categoryPicks': ['회의,영업,출장,개인', 'Meeting,Sales,Trip,Personal'], // 분류 칸 추천 목록(쉼표로 나눈다)
  'cal.f.title': ['제목', 'Title'], 'cal.f.start': ['시작', 'Starts'], 'cal.f.end': ['끝', 'Ends'], 'cal.f.repeat': ['반복', 'Repeat'], 'cal.f.interval': ['간격', 'Every'], 'cal.f.until': ['끝나는 날(비우면 계속)', 'Ends on (blank = never)'],
  'cal.f.calendar': ['캘린더', 'Calendar'], 'cal.f.category': ['분류', 'Category'], 'cal.f.location': ['장소', 'Location'], 'cal.f.note': ['메모', 'Notes'],
  'cal.r.none': ['반복 안 함', 'Does not repeat'], 'cal.r.DAILY': ['매일', 'Daily'], 'cal.r.WEEKLY': ['매주 {w}', 'Weekly on {w}'], 'cal.r.MONTHLY': ['매월 {n}일(없는 달은 건너뜀)', 'Monthly on day {n} (skips short months)'],
  'cal.unit.DAILY': ['일마다', 'day(s)'], 'cal.unit.WEEKLY': ['주마다', 'week(s)'], 'cal.unit.MONTHLY': ['개월마다', 'month(s)'],
  'cal.byAgent': ['{name}(에이전트)가 만들었거나 고친 일정', 'Created or edited by agent {name}'], 'cal.agent': ['에이전트', 'Agent'],
  'cal.readOnly': ['이 캘린더는 읽기만 할 수 있습니다.', 'This calendar is read-only.'],
  'cal.saveRepeat': ['반복 일정 수정', 'Edit recurring event'], 'cal.deleteRepeat': ['반복 일정 삭제', 'Delete recurring event'], 'cal.deleteOne': ['일정 삭제', 'Delete event'],
  'cal.deleteBody': ['삭제하면 되돌릴 수 없습니다.', 'This can’t be undone.'],
  'cal.scope.one': ['이 일정만', 'This event'], 'cal.scope.following': ['이 일정 및 이후 일정', 'This and following events'], 'cal.scope.all': ['모든 일정', 'All events'],
  'cal.error.title': ['제목을 입력하세요', 'Add a title'], 'cal.error.time': ['끝이 시작보다 뒤여야 합니다', 'End must be after start'], 'cal.error.until': ['반복이 끝나는 날은 시작일 뒤여야 합니다', 'Repeat end must be after the start'],
  'cal.error.forbidden': ['이 일정을 고칠 권한이 없습니다', 'You can’t change this event'], 'cal.error.invalid': ['입력값을 확인해 주세요', 'Check the details and try again'],
  'cal.error.missing': ['일정을 찾을 수 없습니다. 이미 지워졌을 수 있습니다', 'Event not found — it may have been deleted'],
  'cal.error.request': ['일정을 불러오거나 저장하지 못했습니다. 잠시 뒤 다시 해 주세요', 'Couldn’t load or save events. Try again shortly'],
  'cal.error.unsupported': ['이 버전은 캘린더 저장을 아직 제공하지 않아요', 'This version can’t save events yet'],
  // Argo 연결 안내 — 서버에 캘린더가 아직 없을 때(404) 빈 달력 위에
  'cal.connect.title': ['캘린더 연결', 'Connect a calendar'],
  'cal.connect.body': ['구글 캘린더를 연결하면 일정이 여기 모이고, 에이전트가 일정을 잡거나 확인할 수 있어요.', 'Connect Google Calendar to see your events here and let agents schedule and check them.'],
  'cal.connect.go': ['커넥터에서 연결', 'Connect in Connectors'], 'cal.connect.add': ['계정 추가', 'Add account'],
  'cal.account.expired': ['로그인 만료', 'Sign-in expired'], 'cal.account.reconnect': ['다시 연결', 'Reconnect'],
  'cal.sample': ['샘플', 'Sample'], 'cal.sampleNote': ['샘플 일정입니다. 저장해도 새로 고치면 처음으로 돌아가요.', 'Sample events. Changes reset when you reload.'],
  'cal.holi.sub': ['쉬는 날 {name}', 'Substitute holiday: {name}'],
  'holi.새해첫날': ['새해첫날', 'New Year’s Day'], 'holi.설날': ['설날', 'Seollal'], 'holi.설날 연휴': ['설날 연휴', 'Seollal holiday'], 'holi.삼일절': ['삼일절', 'Independence Movement Day'],
  'holi.식목일': ['식목일', 'Arbor Day'], 'holi.노동절': ['노동절', 'Labor Day'], 'holi.부처님오신날': ['부처님오신날', 'Buddha’s Birthday'], 'holi.어린이날': ['어린이날', 'Children’s Day'],
  'holi.어버이날': ['어버이날', 'Parents’ Day'], 'holi.스승의날': ['스승의날', 'Teachers’ Day'], 'holi.대통령 선거': ['대통령 선거', 'Presidential election'], 'holi.지방선거일': ['지방선거일', 'Local elections'],
  'holi.현충일': ['현충일', 'Memorial Day'], 'holi.제헌절': ['제헌절', 'Constitution Day'], 'holi.광복절': ['광복절', 'Liberation Day'], 'holi.국군의날': ['국군의날', 'Armed Forces Day'],
  'holi.추석': ['추석', 'Chuseok'], 'holi.추석 연휴': ['추석 연휴', 'Chuseok holiday'], 'holi.개천절': ['개천절', 'National Foundation Day'], 'holi.한글날': ['한글날', 'Hangul Day'],
  'holi.크리스마스 이브': ['크리스마스 이브', 'Christmas Eve'], 'holi.크리스마스': ['크리스마스', 'Christmas'], 'holi.섣달 그믐날': ['섣달 그믐날', 'New Year’s Eve'],
};

const SUB = '쉬는 날 ';
/** 공휴일 표의 이름(한국어 원본) → 지금 언어. 대체공휴일은 '쉬는 날 ○○' 모양. 사전에 없는 새 이름은 원본 그대로 */
export function holidayName(name, t) {
  const tr = (n) => { const k = `holi.${n}`, v = t(k); return v === k ? n : v; };
  return name.startsWith(SUB) ? t('cal.holi.sub', { name: tr(name.slice(SUB.length)) }) : tr(name);
}

/** 전역 t에 없으면 이 사전에서 — lang: 'ko'|'en' */
export function calT(t, lang) {
  return (key, vars) => {
    const v = t(key, vars);
    if (v !== key) return v;
    const pair = CAL_DICT[key];
    if (!pair) return key;
    let s = pair[lang === 'en' ? 1 : 0];
    for (const [k, x] of Object.entries(vars ?? {})) s = s.split(`{${k}}`).join(String(x));
    return s;
  };
}
