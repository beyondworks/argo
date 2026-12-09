// 설정 › 커넥터 탭 — 외부 서비스 연결(구글 등 로그인형·API 키형), MCP 서버 추가, 브라우저(ego lite·Aside) 상태. 화면: app/c/[ws]/settings/page.jsx·connector-rows.mjs.
export default {
  id: 'connectors',
  ko: {
    title: '커넥터 — 외부 서비스 · MCP 서버 · 브라우저 연결',
    keywords: ['커넥터', '외부 서비스 연결', '구글 연결', 'Google', 'Gmail 연결', '구글 캘린더 연결', 'Notion', 'GitHub', 'MCP 서버 추가', '브라우저', 'ego lite', 'Aside', '준비 중', '연결 해제'],
    body: `커넥터는 에이전트가 쓸 외부 서비스를 연결하는 곳입니다. 설정 → "커넥터" 탭에 있습니다. 메일·캘린더 화면의 "커넥터에서 연결"도 이 탭으로 옵니다.

**외부 서비스 연결**
- 서비스마다 한 줄씩 이름, 한 줄 설명, 상태("연결됨"·"연결 안 됨"·"연결 중"·"재연결 필요"·"오류")가 보입니다.
- 목록: Jev(API 키), Notion, Supabase, Linear, Sentry, GitHub, Google(베타 — Gmail·구글 캘린더), AIGIT, Tailscale(API 토큰).
- 로그인형 서비스: "연결"을 누르면 브라우저에 동의 화면이 열리고, 로그인을 마치면 상태가 "연결됨"으로 바뀝니다. "다시 연결"·"연결 해제"도 여기서 합니다.
- Google 줄은 펼치면 "서비스" 목록(Gmail·구글 캘린더)이 나오고, 서비스마다 연결합니다. Gmail·구글 캘린더를 읽고 메일 초안을 만들며, 메일 보내기는 매번 묻습니다.
- 키형 서비스(Jev·Tailscale): 키는 맥 입력 창에서 넣습니다("입력 창 열기"). 이 화면과 에이전트는 값을 볼 수 없습니다.
- 연결 뒤에도 쓰기 작업은 사용자 결재 후에 실행됩니다. 줄에 "쓰기 작업 N개는 사용자 결재 후에 실행됩니다"가 보입니다.
- 이 앱 버전에서 아직 연결할 수 없는 서비스는 "준비 중"으로 보이고 연결 단추가 없습니다.

**MCP 서버 추가**
- 주소를 넣어 다른 MCP 서버를 직접 연결합니다. "이름"과 "주소(https)"를 적고 "추가"를 누른 뒤, "연결"을 눌러 로그인합니다.
- 추가한 서버는 "지우기"로 뺍니다. 지우면 에이전트가 그 서버를 더 쓰지 못하고, 다시 쓰려면 주소를 새로 넣어야 합니다.
- 이 컴퓨터에서 실행하는 MCP 도구(npx 등)는 스킬·도구 화면에서 설치합니다.

**브라우저**
- 에이전트가 웹을 다룰 때 쓰는 브라우저 두 가지와 이 기기에서의 상태를 보여 줍니다.
  - ego lite(추천): 로그인한 사이트를 에이전트가 그대로 쓰는 브라우저. 맥에서만 씁니다.
  - Aside: 내 브라우저 계정으로 에이전트가 웹을 다룹니다. 맥과 윈도우에서 씁니다.
- 상태 표시: "준비됨", "사용 중", "설치 안 됨", "설정 필요", "이 기기에서 못 씀". 이 앱 버전이 상태를 모르면 "준비 중"으로 보입니다.

**비밀 값과의 차이**
- 커넥터는 서비스 연결이고, 비밀 값은 에이전트가 쓸 키·토큰을 이름을 붙여 맡겨 두는 곳입니다(비밀 값 도움말).`,
  },
  en: {
    title: 'Connectors — external services · MCP servers · browsers',
    keywords: ['connectors', 'connected services', 'connect Google', 'Google', 'connect Gmail', 'connect Google Calendar', 'Notion', 'GitHub', 'add MCP server', 'browser', 'ego lite', 'Aside', 'coming soon', 'disconnect'],
    body: `Connectors is where you connect outside services for your agents. It is the "Connectors" tab in Settings. "Connect in Connectors" on the Mail and Calendar screens also leads here.

**Connected services**
- Each service has one row with its name, a one-line summary and a status ("Connected", "Not connected", "Connecting", "Reconnect needed", "Error").
- The list: Jev (API key), Notion, Supabase, Linear, Sentry, GitHub, Google (Beta — Gmail and Google Calendar), AIGIT, Tailscale (API token).
- Sign-in services: "Connect" opens a consent page in your browser; once you finish signing in, the status becomes "Connected". "Reconnect" and "Disconnect" are here too.
- Expand the Google row to see its "Services" (Gmail, Google Calendar) and connect each one. It reads Gmail and Google Calendar and makes mail drafts; sending mail asks every time.
- Key services (Jev, Tailscale): you type the key in the Mac input window ("Open input window"). This page and your agents never see it.
- Even when connected, write actions run only after your approval. A row says "{n} write actions run only after your approval."
- Services this app version cannot connect yet show "Coming soon" and have no connect button.

**Add MCP server**
- Connect another MCP server by its address. Enter "Name" and "Address (https)", press "Add", then press "Connect" to sign in.
- Remove an added server with "Remove". Agents can then no longer use it; to use it again, add its address again.
- MCP tools that run on this computer (npx and so on) are installed from Skills & Tools.

**Browser**
- Shows the two browsers agents use for web work and their state on this device.
  - ego lite (Recommended): a browser your agents use with the sites you are signed in to. macOS only.
  - Aside: your agents work the web with your own browser account. macOS and Windows.
- States: "Ready", "In use", "Not installed", "Setup needed", "Not on this device". If this app version does not know the state, it shows "Coming soon".

**Connectors vs. Secrets**
- Connectors link services; Secrets is where you leave named keys and tokens for agents to use (see the Secrets topic).`,
  },
};
