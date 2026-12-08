// 설정 › 커넥터 목록 — 에이미 설정 › 도구 › 커넥터와 같은 줄(유건 2026-12-09 「커넥터에 현재 Aimee에 있는 목록 전부 적용해줘. (lean office는 제외)」).
// 이름·한 줄 설명은 에이미 main/connectors(service.ts·oauth-service.ts) 원문 그대로다.
// 서버(/api/companies/{ws}/connectors)가 아는 줄만 연결 버튼을 단다. 서버가 아직 모르는 줄은 「준비 중」이다(누르면 오류가 나는 거짓 버튼 금지).

export const AIMEE_CONNECTORS = [
  { id: 'jev', name: 'Jev', kind: 'api-key', secret: 'TYPESAFE_API_KEY',
    summary: ['TypeSafe의 판정 API예요. 에이전트가 "이 상황이 이 조건에 맞을 확률"을 물을 때 써요.', "TypeSafe's judging API: agents ask how likely a situation meets a condition."] },
  { id: 'notion', name: 'Notion', kind: 'oauth',
    summary: ['노션 페이지·데이터베이스를 찾고 읽고 써요.', 'Find, read and write Notion pages and databases.'] },
  { id: 'supabase', name: 'Supabase', kind: 'oauth',
    summary: ['Supabase 프로젝트·데이터베이스를 읽기 전용으로 봐요.', 'Look at Supabase projects and databases, read-only.'] },
  { id: 'linear', name: 'Linear', kind: 'oauth',
    summary: ['Linear 이슈·프로젝트를 찾고 만들고 고쳐요.', 'Find, create and update Linear issues and projects.'] },
  { id: 'sentry', name: 'Sentry', kind: 'oauth',
    summary: ['Sentry 오류와 이슈를 찾아봐요.', 'Find and look at Sentry errors and issues.'] },
  { id: 'github', name: 'GitHub', kind: 'oauth',
    summary: ['GitHub 저장소·이슈·PR을 읽기만 해요.', 'Read GitHub repositories, issues and pull requests (read-only).'] },
  // 구글은 한 줄이고, 서버의 gmail·google-calendar 두 줄을 그 안의 서비스로 묶는다.
  { id: 'google', name: 'Google', kind: 'oauth', beta: true, parts: ['gmail', 'google-calendar'],
    summary: ['Gmail·구글 캘린더를 읽고 메일 초안을 만들어요. 메일 보내기는 매번 물어요.', 'Read Gmail and Google Calendar and make mail drafts. Sending mail asks every time.'] },
  // 에이지트(AIGIT) — 에이미 목록 밖, 유건 2026-12-09 「커넥터에 '에이지트' 추가해줘」. 설명은 AIGIT README.ko 첫 문단, 로고는 앱 아이콘(~/Tools/agenttalk/assets/appiconsm.png)
  { id: 'aigit', name: 'AIGIT', kind: 'local', png: '/logos/aigit.png',
    summary: ['이 PC와 SSH로 닿는 PC의 에이전트를 한 방에 모아 대화시켜요.', 'Brings agents on this PC and PCs you reach over SSH into one room to talk.'] },
  // Tailscale — 유건 2026-12-09 「커넥터에 Tailscale도 추가해줘」. 로고는 Simple Icons(CC0)
  // 서버(#1237)는 API 토큰(입력 창)으로 붙고 도구는 읽기 전용(기기 목록·기기 한 대)이다 — 설명도 그 범위만 쓴다.
  { id: 'tailscale', name: 'Tailscale', kind: 'api-key',
    summary: ['Tailscale로 묶인 내 기기 목록과 상태를 에이전트가 읽기 전용으로 봐요.', 'Agents read the list and status of your devices on Tailscale (read-only).'] },
];

const EXCLUDED = new Set(['lean-office', 'argo-office']); // 유건 2026-12-09 「lean office는 제외」

// 여러 줄의 상태를 한 줄로 — 손볼 것(로그인 만료·오류)이 먼저 보인다(에이미: 「Google 계정 2개 · 로그인 만료」). 그다음 연결됨·연결 중.
function foldStatus(list) {
  const s = list.map((r) => r.status);
  for (const k of ['reauth', 'error', 'connected', 'connecting']) if (s.includes(k)) return k;
  return 'disconnected';
}

/**
 * 에이미 목록 × 서버 줄을 합친다.
 * @param {Array<{id:string,status?:string,name?:string,note?:string,notReady?:boolean,error?:string,dangerous?:unknown[]}>|null} serverRows
 * @param {'ko'|'en'} lang
 */
export function connectorRows(serverRows, lang = 'ko') {
  const li = lang === 'en' ? 1 : 0;
  const byId = new Map((serverRows ?? []).map((r) => [r.id, r]));
  const used = new Set();
  const rows = AIMEE_CONNECTORS.map((c) => {
    const ids = c.parts ?? [c.id];
    const parts = ids.map((id) => byId.get(id)).filter(Boolean);
    parts.forEach((p) => used.add(p.id));
    const known = parts.filter((p) => !p.notReady);
    return {
      id: c.id, name: c.name, kind: parts[0]?.kind ?? c.kind, beta: !!c.beta, secret: c.secret ?? null, png: c.png ?? null,
      custom: false, tailnet: parts[0]?.tailnet && parts[0].tailnet !== '-' ? parts[0].tailnet : '',
      summary: c.summary[li],
      status: known.length ? foldStatus(known) : 'disconnected',
      ready: known.length > 0, // 서버가 연결 방법을 가진 줄만 [연결]을 단다
      parts, // 서버 줄(구글은 gmail·calendar 두 개)
      error: parts.find((p) => p.error)?.error ?? '',
    };
  });
  // 에이미 목록에 없는 서버 줄은 뒤에 그대로 붙인다(지금은 없음 — 서버가 새로 더하면 사라지지 않게)
  for (const r of serverRows ?? []) {
    if (used.has(r.id) || EXCLUDED.has(r.id)) continue;
    // 사용자가 더한 MCP 서버(kind 'custom')도 여기로 온다 — [지우기]가 붙는다.
    rows.push({ id: r.id, name: r.name ?? r.id, kind: r.kind ?? 'oauth', custom: !!r.custom || r.kind === 'custom', tailnet: '', beta: false, secret: null, summary: r.note ?? '',
      status: r.notReady ? 'disconnected' : (r.status ?? 'disconnected'), ready: !r.notReady, parts: [r], error: r.error ?? '' });
  }
  return rows.filter((r) => !EXCLUDED.has(r.id));
}

// 브라우저 — 에이미 설정 › 커넥터 아래 「브라우저」 묶음(유건 2026-12-09 「커넥터에 어사이드 이고라이트까지 추가해줘」).
// 이름·추천 순서(ego → Aside)·플랫폼 조건은 에이미 main/browser/choice.ts 원문. 로고는 두 앱의 아이콘(에이미 assets/logos와 같은 파일).
export const BROWSERS = [
  { id: 'ego-lite', name: 'ego lite', logo: '/logos/ego-lite.png', recommended: true,
    summary: ['로그인한 사이트를 에이전트가 그대로 쓰는 브라우저예요. 맥에서만 쓸 수 있어요.', 'A browser your agents use with the sites you are signed in to. macOS only.'] },
  { id: 'aside', name: 'Aside', logo: '/logos/aside.png', recommended: false,
    summary: ['내 브라우저 계정으로 에이전트가 웹을 다뤄요. 맥과 윈도우에서 쓸 수 있어요.', 'Your agents work the web with your own browser account. macOS and Windows.'] },
];

/** 서버 줄(#1237 {id, state:'ready'|'missing'|'installed-needs-link'|'unsupported', inUse?, why?})과 합친다. 서버가 모르면 준비 중. */
export function browserRows(serverRows, lang = 'ko') {
  const li = lang === 'en' ? 1 : 0;
  const byId = new Map((serverRows ?? []).map((r) => [r.id, r]));
  return BROWSERS.map((b) => {
    const s = byId.get(b.id);
    return { id: b.id, name: b.name, logo: b.logo, recommended: b.recommended, summary: s?.why || b.summary[li],
      known: !!s, state: s?.state ?? '', ready: s?.state === 'ready', inUse: !!s?.inUse };
  });
}
