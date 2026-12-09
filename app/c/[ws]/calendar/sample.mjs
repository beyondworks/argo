// 캘린더 샘플 일정(?sample=1) — 메일 sample.mjs처럼 흐름을 보이기 위한 가짜 일정. 서버에 가지 않고 이 기기 화면에만 쓴다.
// 데이터라 사전 밖 한글 검사(test/app-ui-literal-guard)는 이 파일을 통째로 뺀다 — 화면 문구는 dict.mjs·app/i18n.jsx로만.
import { addDays, allDayRange } from './model.mjs';

/** today·mon = KST 날짜(YYYY-MM-DD), at(day, 'HH:MM') = ISO 시각, row(over) = 기본값을 채운 일정 */
export function sampleEvents({ today, mon, at, row }) {
  const weekly = row({ id: 'ev-weekly', calendar_id: 'g:work', title: '주간 회의', category: '회의', location: '3층 회의실', starts_at: at(addDays(mon, -21), '10:00'), ends_at: at(addDays(mon, -21), '11:00'), rrule: 'FREQ=WEEKLY', exdates: [addDays(mon, 7)], note: '지난주 결정 확인 → 이번 주 할 일 배분' });
  return [
    weekly,
    row({ id: 'ev-weekly-moved', calendar_id: 'g:work', title: '주간 회의(시간 변경)', category: '회의', location: '3층 회의실', starts_at: at(addDays(mon, 8), '14:00'), ends_at: at(addDays(mon, 8), '15:00'), parent_id: 'ev-weekly', recur_on: addDays(mon, 7) }),
    row({ id: 'ev-dentist', title: '치과 예약', category: '개인', starts_at: at(today, '09:30'), ends_at: at(today, '10:00') }),
    row({ id: 'ev-review', calendar_id: 'g:work', crew: 'doyun-researcher', title: '경쟁사 가격 조사 리뷰', category: '회의', starts_at: at(today, '16:00'), ends_at: at(today, '17:00') }),
    row({ id: 'ev-call', calendar_id: 'g:work', title: '파트너 수익 배분 통화', category: '영업', starts_at: at(today, '16:30'), ends_at: at(today, '17:30') }),
    row({ id: 'ev-quote', calendar_id: 'g:work', crew: 'harin-cx', title: '고객 재견적 회신', category: '영업', starts_at: at(addDays(today, 1), '11:00'), ends_at: at(addDays(today, 1), '11:30'), note: '1,800개 기준 단가표로 회신(하린이 메일에서 잡은 일정)' }),
    row({ id: 'ev-dinner', calendar_id: 'g:family', title: '가족 저녁', location: '성수동', starts_at: at(addDays(today, 1), '19:00'), ends_at: at(addDays(today, 1), '21:00') }),
    row({ id: 'ev-partner', calendar_id: 'g:work', title: '파트너 미팅', category: '영업', location: '강남 본사', starts_at: at(addDays(today, 2), '14:00'), ends_at: at(addDays(today, 2), '15:30') }),
    row({ id: 'ev-trip', calendar_id: 'g:work', title: '부산 출장', category: '출장', location: '부산 공장', all_day: true, ...allDayRange(addDays(today, 3), addDays(today, 4)) }),
    row({ id: 'ev-shoot', calendar_id: 'local', crew: 'seon-marketer', title: '스튜디오 촬영', category: '촬영', location: '성수동 스튜디오', starts_at: at(addDays(today, 5), '13:00'), ends_at: at(addDays(today, 5), '18:00') }),
    row({ id: 'ev-card', title: '카드 대금 확인', category: '개인', all_day: true, ...allDayRange(`${today.slice(0, 7)}-25`, `${today.slice(0, 7)}-25`), rrule: 'FREQ=MONTHLY' }),
    row({ id: 'ev-off', calendar_id: 'g:holiday', title: '팀 워크숍', all_day: true, ...allDayRange(addDays(mon, 11), addDays(mon, 11)) }),
  ];
}
