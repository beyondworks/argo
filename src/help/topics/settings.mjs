// 도움말 — 설정 화면: 탭 7개(일반·AI 연결·연결·커넥터·비밀 값·기기·데이터·위험 구역)와 각 카드. app/c/[ws]/settings/page.jsx SETTINGS_TABS와 맞춘다.
export default {
  id: 'settings',
  ko: {
    title: '설정 화면 안내',
    keywords: ['설정', '설정 탭', '일반', 'AI 연결', '연결', '커넥터', '비밀 값', '기기·데이터', '위험 구역', '언어', '테마', '글래스', '투명도', '표시 배율', '회사 이름', '회사 삭제', '기본 러너·모델'],
    body: `설정은 왼쪽 레일 맨 아래 톱니바퀴(또는 사이드바 아래 "설정")에서 엽니다. 탭은 7개이고, 글래스 테마에서는 사이드바 자리에 세로로, 다른 테마에서는 화면 위에 가로로 보입니다. 마지막으로 연 탭이 다시 열립니다.

**일반**
- 회사 정보: 회사 이름을 바꾸고 "저장"합니다.
- 제원: 등록번호·사용자·취항일·에이전트 수·기억·엔진(지금 쓸 수 있는 러너)을 보여 줍니다.
- 언어: 화면 언어(한국어/English). 어디서든 ⌘+/(윈도우 Ctrl+/)로 바꿉니다. 같은 카드에 "에이전트 응답 언어"(에이전트가 답·기억을 쓰는 언어, 회사마다)가 있습니다.
- 표시 배율: 화면 전체를 확대·축소합니다(−·+·"기본값"). ⌘+·⌘−·⌘0으로도 조절합니다.
- 풀 오토 모드: 사용자가 직접 시킨 일을 결재 없이 실행합니다(결재 도움말).
- 테마: "기본 테마"(글래스·그래파이트·아르고·리넨)와 "모드"(시스템·라이트·다크). 글래스를 고르면 "가운데 창 투명도"와 "옆 패널 투명도" 조절바가 나옵니다. "다른 스킨"에서 다른 색을 고릅니다. 글래스에서는 스킨의 색만 입히고, 같은 스킨을 다시 누르거나 "Original"을 누르면 기본 글래스로 돌아갑니다.
- Hermes·OpenClaw 데이터 가져오기: 이 기기의 Hermes·OpenClaw(그리고 Claude·Codex 스킬·도구 설정)에서 고른 항목만 복사합니다.

**AI 연결**
- 기본 러너·모델: 러너를 따로 정하지 않은 에이전트가 이 러너와 모델로 일합니다. 러너는 "자동 (연결 순서)" 또는 연결한 러너, 모델은 "러너 기본" 또는 그 러너의 모델입니다. 영입 카드·루틴 초안 같은 배경 작업도 이 모델을 씁니다.
- 러너 연결: 에이전트의 AI 엔진을 API 키·구독·이 컴퓨터 로그인으로 연결합니다. 글래스 테마에서는 "연결됨 N"과 접힌 "아직 연결 안 된 러너 N개"로 묶여 보입니다(러너 도움말).

**연결**
- 알림 받을 메신저: 결재 요청·작업 완료·쪽지·루틴 결과를 받을 곳(텔레그램·슬랙)을 체크합니다.
- 텔레그램 연결·슬랙 연결: 봇 토큰을 넣고 연결 코드로 내 계정을 고정합니다(메신저 도움말).

**커넥터**
- 외부 서비스 연결(구글·Notion·GitHub 등), MCP 서버 추가, 브라우저(ego lite·Aside) 상태(커넥터 도움말).

**비밀 값**
- 에이전트가 쓸 API 키·토큰을 이름을 붙여 맡깁니다. 값은 맥 입력 창에서 넣고 화면과 에이전트는 볼 수 없습니다(비밀 값 도움말).

**기기·데이터**
- 다른 기기와 연결: 같은 계정으로 로그인하면 회사가 자동으로 내려옵니다. 셀프호스팅에서는 "연결 코드 만들기"로 코드를 만듭니다.
- 앱 업데이트: 현재 버전, "업데이트 확인"과 설치.
- 시스템 권한: 데스크톱 앱에서 macOS 파일 권한이나 Windows 랜섬웨어 방지 설정을 여는 단추.
- 터미널에서 argo 쓰기: 터미널 명령 argo를 등록합니다.
- 데이터 내보내기: 이 회사의 대화·기억·에이전트 카드를 고른 폴더로 복사합니다.
- 휴지통: 지운 대화를 "복구"하거나 "영구 삭제"합니다. 사이드바 "휴지통"이 이 카드로 옵니다(휴지통 도움말).
- 외부 작업 폴더: 에이전트가 회사 폴더 밖에서 일할 폴더(최대 8개, 이 컴퓨터에만 적용).
- 기기 간 동기화: 요금제, 동기화 상태, 이 기기가 실행 담당인지, 자격 증명 동기화(동기화·요금제 도움말).
- 종단간 암호화: 동기화되는 회사 데이터를 내 기기에서 만든 열쇠로 암호화합니다.
- 옵시디언에서 가져오기: 옵시디언 볼트를 미리보기 후 기억 구조에 맞게 복사합니다. 원본 볼트는 고치지 않습니다.

**위험 구역**
- 회사 삭제: 회사 이름과 "삭제하겠습니다"를 입력해야 실행됩니다. 목록에서 사라지지만 데이터는 바로 지워지지 않고 보존됩니다.
- 삭제한 회사: 삭제한 회사를 되돌립니다. 홈 화면의 "삭제한 회사 n개 · 되돌리기"에서도 됩니다. 다른 기기에서도 삭제했다면 그 기기에서도 되돌립니다.

설정 맨 아래에는 "약관 및 개인정보" 링크가 있습니다.`,
  },
  en: {
    title: 'Settings screen guide',
    keywords: ['settings', 'settings tabs', 'general', 'AI connection', 'connections', 'connectors', 'secrets', 'devices & data', 'danger zone', 'language', 'theme', 'glass', 'transparency', 'display zoom', 'company name', 'delete company', 'default runner & model'],
    body: `Open Settings from the gear at the bottom of the left rail (or "Settings" at the bottom of the sidebar). There are seven tabs: in the Glass theme they are listed vertically in the sidebar's place, in other themes across the top. The tab you used last opens again.

**General**
- Company Info: rename the company and press "Save".
- Specifications: Unit, User, Commissioned, Agents, Vault and Engine (runners usable now).
- Language: display language (한국어/English). Toggle anywhere with ⌘+/ (Ctrl+/ on Windows). The same card holds "Agent response language" (the language agents use for replies and memory, per company).
- Display zoom: scale the whole screen (−, +, "Reset"). Also ⌘+, ⌘−, ⌘0.
- Full auto mode: run work you gave directly without approvals (see the Approvals topic).
- Theme: "Base theme" (Glass, Graphite, Argo, Linen) and "Appearance" (System, Light, Dark). With Glass, "Center pane transparency" and "Side panel transparency" sliders appear. "Other skins" offers other colors; in Glass it only applies the skin's colors, and pressing the same skin again or "Original" returns to plain Glass.
- Import Hermes & OpenClaw data: copy only the items you pick from Hermes or OpenClaw on this device (Claude and Codex skills and tool settings too).

**AI connection**
- Default runner & model: agents without their own runner work with this runner and model. Runner is "Auto (connection order)" or a connected runner; model is "Runner default" or one of that runner's models. Background work such as hiring cards and routine drafts also uses this model.
- Runner connections: connect the agents' AI engines by API key, subscription or this computer's login. In the Glass theme they are grouped as "Connected N" and a collapsed "N runners not connected yet" (see the Runners topic).

**Connections**
- Where to receive agent notifications: check where approval requests, task results, agent mail and routine results go (Telegram, Slack).
- Telegram / Slack: add a bot token and lock in your account with the pairing code (see the Messenger topic).

**Connectors**
- Connected services (Google, Notion, GitHub and more), Add MCP server, and Browser (ego lite, Aside) status (see the Connectors topic).

**Secrets**
- Leave named API keys and tokens for agents. You type values in the Mac input window; this page and agents never see them (see the Secrets topic).

**Devices & data**
- Link another device: signing in with the same account brings the company down automatically. For self-hosting, make a code with "Create link code".
- App updates: current version, "Check for updates", install.
- System Permissions: in the desktop app, buttons that open macOS file permissions or Windows ransomware protection.
- Use argo in the terminal: register the argo terminal command.
- Export Data: copy this company's conversations, memory and agent cards to a folder you choose.
- Trash: "Restore" or "Delete forever" deleted conversations. "Trash" in the sidebar leads to this card (see the Trash topic).
- External Work Folders: folders outside the company workspace agents may work in (up to 8, this computer only).
- Cross-device Sync: plan, sync status, whether this device runs the agents, credential sync (see the Sync and Plan topics).
- End-to-end encryption: encrypt synced company data with a key created on your device.
- Import from Obsidian: preview, then copy an Obsidian vault into the memory structure. Your vault is never modified.

**Danger zone**
- Delete Company: requires typing the company name and "delete this". It disappears from the list, but the data is kept rather than erased immediately.
- Deleted companies: restore a deleted company. "{n} deleted · Restore" on the home screen does the same. If you deleted it on another device as well, restore it there too.

At the very bottom of Settings is the "Terms & Privacy" link.`,
  },
};
