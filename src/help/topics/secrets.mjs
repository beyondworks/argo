// 설정 › 비밀 값 탭 — 이름 붙인 키·토큰을 맡기기, 맥 입력 창으로 값 넣기, 에이전트 요청 넣기·넘기기, 범위·값 바꾸기·지우기. 화면: app/c/[ws]/settings/secrets-card.jsx.
export default {
  id: 'secrets',
  ko: {
    title: '비밀 값 — 에이전트가 쓸 키·토큰 맡기기',
    keywords: ['비밀 값', '비밀값', 'API 키 저장', '토큰 저장', '키 맡기기', '비밀 값 추가', '입력 창 열기', '값 바꾸기', '범위', '비밀번호', '시크릿'],
    body: `비밀 값은 에이전트가 일할 때 쓸 API 키·토큰 같은 값을 이름을 붙여 맡겨 두는 곳입니다. 설정 → "비밀 값" 탭에 있습니다.

**값 넣기**
- "비밀 값 추가"를 누르고 "이름"과 "설명"(어디에 쓰는 값인지, 선택)을 적은 뒤 "입력 창 열기"를 누릅니다.
- 이름은 영문 대문자·숫자·밑줄로, 글자로 시작합니다(예: NEWS_API_KEY).
- 값은 맥 입력 창에서 넣습니다. 이 화면과 에이전트는 값을 볼 수 없습니다. 값은 6자 이상이어야 합니다.
- 입력 창이 떠 있는 동안 "입력 창에서 기다리는 중"이 보이고, 끝나면 "저장됨" 또는 "넣지 않음"이 보입니다.
- 이 컴퓨터에서 입력 창을 띄울 수 없으면 "맥 앱에서 넣어 주세요" 안내가 나옵니다.

**에이전트가 요청할 때**
- 에이전트가 일하다 필요한 값을 요청하면 이 탭에 "○○가 비밀 값 ○○을 요청했어요" 줄이 생깁니다.
- "넣기"를 누르면 입력 창이 열립니다. 필요 없으면 "넘기기"를 누릅니다.

**저장한 값 관리**
- 줄마다 범위, 값의 끝 몇 글자, 마지막으로 쓴 때("… 에 씀"/"아직 쓰지 않음"), 설명이 보입니다. 커넥터용 값에는 "커넥터 전용"이 붙습니다.
- "범위": 어느 에이전트에게 줄지 정합니다. "모든 에이전트" 또는 고른 에이전트만. 셸을 쓰는 에이전트는 이 제한을 넘을 수 있습니다.
- "값 바꾸기": 입력 창을 다시 열어 새 값으로 바꿉니다.
- "지우기": 확인 창에서 지웁니다. 지우면 에이전트가 이 값을 더 쓰지 못하고, 다시 쓰려면 값을 새로 넣어야 합니다.

**알아 둘 것**
- 키·비밀번호를 대화창에 붙여넣지 말고 여기에 넣습니다.
- 서비스 로그인 연결은 커넥터 탭, AI 러너의 키는 AI 연결 탭에서 합니다.
- "이 버전은 비밀 값 보관을 아직 제공하지 않아요."가 보이면 이 앱 버전에서는 이 기능을 쓸 수 없다는 뜻입니다.`,
  },
  en: {
    title: 'Secrets — leave keys and tokens for agents to use',
    keywords: ['secrets', 'secret', 'store API key', 'store token', 'leave a key', 'add secret', 'open input window', 'replace value', 'scope', 'password', 'credentials'],
    body: `Secrets is where you leave values agents need while working, such as API keys and tokens, under a name. It is the "Secrets" tab in Settings.

**Adding a value**
- Press "Add secret", fill in "Name" and "Description" (what it is for, optional), then press "Open input window".
- Names use capital letters, digits and underscores, starting with a letter (e.g. NEWS_API_KEY).
- You type the value in the Mac input window. This page and your agents never see it. The value must be 6 or more characters.
- While the window is open it says "Waiting in the input window"; afterwards it shows "Saved" or "Not added".
- If this computer cannot show the input window, you are asked to add it from the Mac app.

**When an agent asks**
- If an agent needs a value while working, a row "{who} asked for the secret {name}" appears in this tab.
- "Add value" opens the input window. If it is not needed, press "Dismiss".

**Managing saved values**
- Each row shows the scope, the last few characters of the value, when it was last used ("used …" / "not used yet") and the description. Values for connectors are marked "Connector only".
- "Scope": choose which agents get it — "All agents" or only the agents you pick. Agents with a shell can get past this limit.
- "Replace value": opens the input window again for a new value.
- "Remove": confirm in the dialog. Agents can no longer use the value; to use it again, add it again.

**Good to know**
- Do not paste keys or passwords into a chat; put them here.
- Service sign-ins go in the Connectors tab, and AI runner keys in the AI connection tab.
- "This version does not keep secrets yet." means this app version cannot use this feature.`,
  },
};
