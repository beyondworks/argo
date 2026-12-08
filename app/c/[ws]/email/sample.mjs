// 샘플 메일(?sample=1) — 오피스 예시 모드(data/sample.js·seedSample)처럼 흐름을 보이기 위한 가짜 메일. 화면 위에 「샘플」이 붙고 서버에 가지 않는다.
// 계정 둘(개인 Gmail·회사 Workspace)로 다중 계정 화면을 보인다. 주소는 모두 .example 도메인이다.
const H = 3600_000, D = 24 * H;
const iso = (ms) => new Date(Date.now() - ms).toISOString();

export const sampleAccounts = () => [
  { id: 'acc-me', provider: 'google', address: 'yoogeon@gmail.example', display_name: 'Yoogeon', hosted_domain: null, status: 'ok' },
  { id: 'acc-work', provider: 'google', address: 'yoogeon@beyondworks.example', display_name: 'Yoogeon', hosted_domain: 'beyondworks.example', status: 'ok' },
];

const KO = {
  m1: ['박지현', 'jihyun.park@hanbit-corp.example', '10월 납품 견적 재요청드립니다', '안녕하세요, 한빛코퍼레이션 박지현입니다.\n\n지난주 보내주신 견적에서 수량을 1,800개로 늘려 다시 받아볼 수 있을까요? 금요일까지 회신 주시면 내부 결재에 올리겠습니다.\n\n감사합니다.'],
  m1r: ['나', 'yoogeon@beyondworks.example', 'Re: 10월 납품 견적 재요청드립니다', '박지현님, 안녕하세요.\n\n1,800개 기준 단가를 정리해 금요일 오전까지 보내드리겠습니다.'],
  m2: ['Stripe', 'receipts@stripe.example', '결제 영수증 — Argo Pro 월간', '결제가 완료되었습니다.\n\n금액: ₩29,000\n기간: 2026-12-09 ~ 2027-01-08\n\n영수증 보기: https://dashboard.stripe.example/receipts/abc'],
  m3: ['이서윤', 'seoyun.lee@studio-mo.example', '상세페이지 시안 2차 전달드립니다', '안녕하세요, 스튜디오 모 이서윤입니다.\n\n말씀하신 부분 반영한 2차 시안 첨부드립니다. 확인 부탁드립니다.'],
  m4: ['Google Calendar', 'calendar-notification@google.example', '초대: 주간 운영 회의 (12월 10일 수요일 오전 10시)', '주간 운영 회의에 초대되었습니다.\n\n일시: 12월 10일 수요일 오전 10:00 ~ 11:00\n장소: Google Meet'],
  m5: ['GitHub', 'noreply@github.example', '[beyondworks/argo] PR #1232 검수 통과', 'crew-reviewer가 PR #1232를 승인했습니다.\n\nhttps://github.example/beyondworks/argo/pull/1232'],
  m6: ['뉴스레터 데일리', 'hello@daily-news.example', '오늘의 AI 소식 5가지', null],
  m7: ['나', 'yoogeon@gmail.example', '여행 일정 공유', '다음 달 제주 일정 정리해서 보내요.\n\n1일차: 도착·숙소\n2일차: 오름 산책'],
  m8: ['쿠팡', 'order@coupang.example', '주문하신 상품이 배송 출발했습니다', '주문 번호 1234-5678 상품이 오늘 출발했습니다.'],
  d1: ['나', 'yoogeon@beyondworks.example', '1월 협업 제안', '김민수님, 1월 협업 건으로 한 번 뵙고 싶습니다. 가능한 날짜를'],
  t1: ['광고 알림', 'ads@promo.example', '연말 특가 마지막 날!', '오늘 자정까지 전 품목 30% 할인.'],
};
const EN = {
  m1: ['Jihyun Park', 'jihyun.park@hanbit-corp.example', 'Requesting an updated quote for October delivery', 'Hello, this is Jihyun Park from Hanbit Corp.\n\nCould you resend the quote for 1,800 units instead? If we hear back by Friday, I will put it up for internal approval.\n\nThank you.'],
  m1r: ['Me', 'yoogeon@beyondworks.example', 'Re: Requesting an updated quote for October delivery', 'Hi Jihyun,\n\nI will send the unit prices for 1,800 units by Friday morning.'],
  m2: ['Stripe', 'receipts@stripe.example', 'Receipt — Argo Pro monthly', 'Your payment went through.\n\nAmount: ₩29,000\nPeriod: 2026-12-09 to 2027-01-08\n\nView receipt: https://dashboard.stripe.example/receipts/abc'],
  m3: ['Seoyun Lee', 'seoyun.lee@studio-mo.example', 'Second draft of the product page', 'Hello, this is Seoyun from Studio Mo.\n\nAttached is the second draft with your notes applied. Please take a look.'],
  m4: ['Google Calendar', 'calendar-notification@google.example', 'Invitation: Weekly ops meeting (Wed Dec 10, 10am)', 'You are invited to the weekly ops meeting.\n\nWhen: Wed Dec 10, 10:00–11:00\nWhere: Google Meet'],
  m5: ['GitHub', 'noreply@github.example', '[beyondworks/argo] PR #1232 review passed', 'crew-reviewer approved PR #1232.\n\nhttps://github.example/beyondworks/argo/pull/1232'],
  m6: ['Daily Newsletter', 'hello@daily-news.example', '5 AI stories for today', null],
  m7: ['Me', 'yoogeon@gmail.example', 'Trip plan', 'Here is the Jeju plan for next month.\n\nDay 1: arrive, hotel\nDay 2: oreum walk'],
  m8: ['Coupang', 'order@coupang.example', 'Your order has shipped', 'Order 1234-5678 left the warehouse today.'],
  d1: ['Me', 'yoogeon@beyondworks.example', 'Collaboration proposal for January', 'Hi Minsu, I would like to meet about the January collaboration. Could you'],
  t1: ['Promo alerts', 'ads@promo.example', 'Last day of the year-end sale!', '30% off everything until midnight.'],
};
const NEWS_HTML = (en) => `<div style="font-family:sans-serif"><h2 style="margin:0 0 8px">${en ? '5 AI stories for today' : '오늘의 AI 소식 5가지'}</h2>
<img src="https://images.daily-news.example/banner.png" alt="" width="560" style="border-radius:8px">
<ol><li>${en ? 'Agents that share memory folders' : '폴더 단위로 기억을 나누는 에이전트'}</li><li>${en ? 'Liquid glass in desktop apps' : '데스크톱 앱의 리퀴드 글래스'}</li><li>${en ? 'Cheaper long context' : '더 싸진 긴 문맥'}</li></ol>
<p><a href="https://daily-news.example/today">${en ? 'Read more' : '전체 읽기'}</a></p></div>`;

export function sampleMails(lang = 'ko') {
  const S = lang === 'en' ? EN : KO;
  const mk = (key, account, ms, extra) => {
    const [from, addr, subject, body] = S[key];
    const gid = `g-${key}`;
    return { id: `${account}.${gid}`, gid, account, threadId: extra?.threadId ?? gid, folder: 'inbox', labels: ['INBOX'], from, addr, to: account === 'acc-work' ? 'yoogeon@beyondworks.example' : 'yoogeon@gmail.example',
      subject, snippet: body ? body.replace(/\s+/g, ' ').slice(0, 120) : (lang === 'en' ? 'Agents that share memory folders · Liquid glass in desktop apps · Cheaper long context' : '폴더 단위로 기억을 나누는 에이전트 · 데스크톱 앱의 리퀴드 글래스 · 더 싸진 긴 문맥'),
      at: iso(ms), unread: false, starred: false, ...extra };
  };
  return [
    mk('m1', 'acc-work', 18 * 60_000, { unread: true, threadId: 't-quote' }),
    mk('m1r', 'acc-work', 9 * 60_000, { threadId: 't-quote', folder: 'sent', labels: ['SENT'], from: S.m1r[0], to: 'jihyun.park@hanbit-corp.example' }),
    mk('m3', 'acc-work', 2 * H, { unread: true, starred: true, hasAttach: true }),
    mk('m4', 'acc-work', 5 * H),
    mk('m5', 'acc-work', 26 * H),
    mk('m2', 'acc-me', 40 * 60_000, { unread: true }),
    mk('m6', 'acc-me', 3 * H, { unread: true }),
    mk('m8', 'acc-me', 2 * D),
    mk('m7', 'acc-me', 4 * D, { folder: 'sent', labels: ['SENT'], to: 'family@gmail.example' }),
    mk('d1', 'acc-work', 50 * 60_000, { folder: 'drafts', labels: ['DRAFT'], draftId: 'd-1', to: 'minsu.kim@hanbit.example' }),
    mk('t1', 'acc-me', 6 * D, { folder: 'trash', labels: ['TRASH'] }),
    { ...mk('m5', 'acc-me', 12 * D, { folder: 'archive', labels: [] }), id: 'acc-me.g-arch', gid: 'g-arch', threadId: 'g-arch' },
  ];
}

/** 본문 — 메일마다 글자 본문(뉴스레터는 원격 그림이 든 HTML), 시안 메일은 첨부 이름 */
export function sampleBody(m, lang = 'ko') {
  if (m._body) return { ...m._body, cc: '', to: m.to, messageId: '', references: '', inReplyTo: '', attachments: [] };
  const S = lang === 'en' ? EN : KO;
  const key = String(m.gid ?? '').replace(/^g-/, '');
  const text = S[key]?.[3] ?? m.snippet ?? '';
  return {
    text: text ?? '', html: key === 'm6' ? NEWS_HTML(lang === 'en') : null,
    cc: key === 'm1' ? 'purchase@hanbit-corp.example' : '', to: m.to, messageId: `<${m.gid}@sample>`, references: '', inReplyTo: '',
    attachments: key === 'm3' ? [{ id: 'a1', name: lang === 'en' ? 'product-page-v2.pdf' : '상세페이지_2차.pdf', size: 2_340_000, type: 'application/pdf' }, { id: 'a2', name: 'hero.png', size: 812_000, type: 'image/png' }] : [],
  };
}
