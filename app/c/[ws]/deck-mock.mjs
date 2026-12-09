// 시안 확인용 목 데이터 — 개발 서버(next dev)에서 주소에 ?mock=1이 붙었을 때만 데크 위젯 응답을 채운다.
// 운영 빌드(NODE_ENV=production)에서는 이 분기가 통째로 빠진다. 실제 데이터·서버는 건드리지 않고 브라우저 fetch만 바꾼다.
// 유건 2026-12-08 「앞에 카드들에 목 데이터 다 채워봐」.
const ago = (m) => new Date(Date.now() - m * 60_000).toISOString();

function fixtures(ws, agents) {
  const s = (i) => agents[i % Math.max(1, agents.length)]?.slug ?? 'crew';
  return {
    [`/api/companies/${ws}/tasks`]: {
      running: [
        { slug: s(0), ts: ago(2), gist: '경쟁사 3곳 가격표 비교 정리' },
        { slug: s(1), ts: ago(6), gist: '환불 문의 12건 답장 초안 작성' },
        { slug: s(2), ts: ago(11), gist: '이번 주 광고 소재 카피 5안' },
        { slug: s(0), ts: ago(14), gist: '신규 리드 20곳 회사 정보 조사' },
        { slug: s(1), ts: ago(20), gist: 'FAQ 문서 정리' },
      ],
      recent: Array.from({ length: 14 }, (_, k) => ({ slug: s(k), ts: ago(30 + k * 70) })),
    },
    [`/api/companies/${ws}/routines`]: {
      routines: [
        { id: 'm1', enabled: true, schedule: { time: '09:00' }, title: '아침 브리핑', agentSlug: s(0) },
        { id: 'm2', enabled: true, schedule: { time: '13:30' }, title: '고객 문의 모아 보기', agentSlug: s(1) },
        { id: 'm3', enabled: true, schedule: { time: '17:00' }, title: '주간 업무 보고', agentSlug: s(2) },
        { id: 'm4', enabled: true, schedule: { time: '18:30' }, title: '경쟁사 가격 점검', agentSlug: s(0) },
        { id: 'm5', enabled: true, schedule: { time: '20:00' }, title: '내일 일정 정리', agentSlug: s(1) },
      ],
    },
    [`/api/companies/${ws}/mail`]: { pending: [{}, {}, {}, {}, {}], dead: [{}] },
    [`/api/companies/${ws}/keys`]: { runners: { claude: { name: 'Claude', company: { connected: true } } } },
    [`/api/companies/${ws}/activity`]: {
      events: [
        { type: 'turn', ts: ago(3), slug: s(0), ok: true, gist: '경쟁사 가격표를 표로 정리했어요.' },
        { type: 'turn', ts: ago(18), slug: s(1), ok: true, gist: '환불 문의 답장 초안 8건을 결재함에 올렸어요.' },
        { type: 'turn', ts: ago(42), slug: s(2), ok: false, gist: '광고 계정 연결이 끊겨 소재 업로드를 멈췄어요.' },
        { type: 'turn', ts: ago(95), slug: s(0), ok: true, gist: '아침 브리핑을 보냈어요.' },
      ],
    },
  };
}

export function installDeckMock(ws) {
  if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') return;
  if (!new URLSearchParams(window.location.search).has('mock')) return;
  if (window.__argoDeckMock === ws) return;
  window.__argoDeckMock = ws;
  const real = window.fetch.bind(window);
  let agents = [];
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url ?? '';
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    if (init?.method && init.method !== 'GET') return real(input, init);
    if (path === `/api/companies/${ws}`) {
      const res = await real(input, init);
      const d = await res.json().catch(() => ({}));
      agents = d.agents ?? [];
      d.limits = [{ runner: 'codex', windows: [{ pct: 24 }] }, { runner: 'claude', windows: [{ pct: 62 }, { pct: 38 }] }, { runner: 'kimi', windows: [{ pct: 9 }] }, { runner: 'antigravity', windows: [{ pct: 41 }] }, { runner: 'gemini', windows: [{ pct: 17 }] }, { runner: 'grok', windows: [{ pct: 5 }] }];
      return new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (path.startsWith(`/api/companies/${ws}/`) && !agents.length) {
      agents = await real(`/api/companies/${ws}`).then((r) => r.json()).then((d) => d.agents ?? []).catch(() => []);
    }
    const f = fixtures(ws, agents)[path];
    if (f) return new Response(JSON.stringify(f), { status: 200, headers: { 'content-type': 'application/json' } });
    return real(input, init);
  };
}
