import { cmpVersion } from '../src/version-compare.mjs';

export const UPDATE_NOTES_STORAGE_KEY = 'argo-update-notes-version';
export const UPDATE_NOTES = Object.freeze({
  '0.1.89': Object.freeze(['updates.note.models', 'updates.note.effort', 'updates.note.background', 'updates.note.workflow']),
  '0.1.90': Object.freeze(['updates.note.steer', 'updates.note.firstSend']),
  '0.1.91': Object.freeze(['updates.note.sonnet55', 'updates.note.msgrMarker']),
  '0.1.92': Object.freeze(['updates.note.personalCrews', 'updates.note.msgrAutoConnect']),
  '0.1.93': Object.freeze(['updates.note.cliBundled', 'updates.note.splash']),
  '0.1.94': Object.freeze(['updates.note.sessionMsg', 'updates.note.inboundCard', 'updates.note.fullAutoScope', 'updates.note.autoAttach', 'updates.note.shipSplash']),
  '0.1.95': Object.freeze(['updates.note.updateWhere', 'updates.note.oneRoomAlerts', 'updates.note.channelRecall', 'updates.note.syncCopies']),
  // 근거 커밋 — agentRename: 322616be(T1)·fdc51cde(T5 이름 호칭) / companyRestore: f3610ff1(F14)·f1f41f80(UM3)·396b1bbd
  // longChat: f0e792b1(B2 네이티브 요약 압축)·c6e8dc6d(B3' CLI·이어받기 예산+누적 요약, 안내 줄) / phoneScreen: 26382ba3(UM1)·eea43dfb(M1)·4ea447ca(UL9)·396b1bbd·e004baa7
  // errorText: 4b642752(F11)·191046c8(UL6)·f9561ac8(UL5)·ad43f7db(M3)·8796a8dd(F3) / msgrCard: d6ce9ab3(CX-12·CX-13)
  '0.1.96': Object.freeze(['updates.note.agentRename', 'updates.note.companyRestore', 'updates.note.longChat',
    'updates.note.phoneScreen', 'updates.note.errorText', 'updates.note.msgrCard']),
  // 근거 PR — cliStandalone: #843(맥·윈도우 단독 설치·argo uninstall)·#845(--version) / msgrCommands: #837
  '0.1.97': Object.freeze(['updates.note.cliStandalone', 'updates.note.msgrCommands']),
  // 근거 PR — routineVisible: #854 / gpt61Sol: #855 / msgrRunnerYield: #856
  '0.1.98': Object.freeze(['updates.note.routineVisible', 'updates.note.gpt61Sol', 'updates.note.msgrRunnerYield']),
  '0.1.99': Object.freeze(['updates.note.oneConversation', 'updates.note.personalApprovals', 'updates.note.assistantTab']),
  // 근거 PR — contextBudget: #880 / chatImages: #882 / macFirst: #884 / gpt55Retire: #887
  // #874(재시동 직후 앱이 상주 자리를 먼저 차지)는 소스 설치 상주(LaunchAgent next start)에만 생겨 일반 사용자 안내에서 뺐다(분리 검수 2026-10-09)
  '0.1.100': Object.freeze(['updates.note.contextBudget', 'updates.note.chatImages', 'updates.note.macFirst', 'updates.note.gpt55Retire', 'updates.note.assistantOnce']),
  // 0.1.101 발행에 들어가는 안내 — heartbeatName: 비서 → 하트비트 이름 변경(화면·에이전트 안내·알림 글 머리). 같은 버전의 다른 안내는 각 PR이 이 줄에 더한다
  '0.1.101': Object.freeze(['updates.note.heartbeatName', 'updates.note.heartbeatRoutine', 'updates.note.goalHeartbeat', 'updates.note.agentSelf', 'updates.note.turnTrace']), // heartbeatRoutine: 하트비트 관리 → 루틴 '내 하트비트'(확인 주기) · goalHeartbeat: 목표 하트비트(이룰 때까지 확인하고 꺼짐)
  // 0.1.102 — freeAgents: 무료 계정도 최신 앱이면 메신저 에이전트 4명(#945) · msgrPro: 메신저에서 Pro 결제(#944) · attachLimit: 무료 첨부 1GB(#946) · msgrQuiet: 게이트웨이 쉬는 동안 조회 감소(#943) · syncFaster: 동기화 속도·50MB 제외(#938)
  '0.1.102': Object.freeze(['updates.note.freeAgents', 'updates.note.msgrPro', 'updates.note.attachLimit', 'updates.note.msgrQuiet', 'updates.note.syncFaster']),
  // 0.1.103 — agentConnect: 설치본에서 에이전트 원클릭 연결이 안 되던 것 수정(#951) · versionStamp: 설치본이 버전을 0.0.0으로 알리던 것 수정(#949)
  '0.1.103': Object.freeze(['updates.note.agentConnect', 'updates.note.versionStamp']),
  // 0.1.104 — keepAgents: 무료 계정 유지할 에이전트 고르기(#958·#966·#969) · proFiles: Pro 첨부 500MB·20GB(#956), 연결 도구 플랜별 상한(#968), 유료 조직 손님 첨부(#959)
  '0.1.104': Object.freeze(['updates.note.keepAgents', 'updates.note.proFiles']),
  // 0.1.105 — msgrDiagnose: 메신저 연결 진단 카드(#979) · runnerAuthExpired: 실행기 로그인 만료 안내·재로그인 시 해제(#980·#984) · codexKorean: codex 답 한글 깨짐(#982) · codexChatgpt: ChatGPT 계정 codex 작업 실패(#975)
  '0.1.105': Object.freeze(['updates.note.msgrDiagnose', 'updates.note.runnerAuthExpired', 'updates.note.codexKorean', 'updates.note.codexChatgpt']),
  // 0.1.106 — firstSyncHome: 새 기기 첫 동기화 중 홈 '내려받는 중'·목록 다시 부르기(#988)
  '0.1.106': Object.freeze(['updates.note.firstSyncHome']),
  // 0.1.107 — appGate: 지원이 끝난 옛 버전은 일시 정지 화면 + [지금 업데이트](#1000) · officeSplit: 아르고 오피스 분리 — 오피스 연결·내 하트비트(오피스 일정·메일) 알림 제거, 목표 하트비트 유지(#1001·#1002)
  '0.1.107': Object.freeze(['updates.note.appGate', 'updates.note.officeSplit']),
  '0.1.108': Object.freeze(['updates.note.googleConnect', 'updates.note.skillsMarket', 'updates.note.geminiDefault']),
  '0.1.109': Object.freeze(['updates.note.syncFix']),
  // 0.1.110 — ownerNotice: 다른 사람 방에서 내 에이전트가 실행기 문제로 답하지 못하면 주인 개인 1:1로 알림(#1026) · codexRecover: codex 로그인 만료 자동 회복(#1027) · deviceHandoff: 바쁘거나 꺼진 기기 대신 같은 계정 다른 기기가 답함(#1028)
  '0.1.110': Object.freeze(['updates.note.ownerNotice', 'updates.note.codexRecover', 'updates.note.deviceHandoff']),
  // 0.1.111 — connectFresh: 첫 연결 직후 업데이트 요구 오류·연결 카드 새로 읽기(#1038·#1040) · noRunnerNotice: 연결된 AI가 없어 답 못 하면 방에 원인 안내(#1042) · singleDevice: 기기 하나뿐이면 바로 안내(#1045)
  '0.1.111': Object.freeze(['updates.note.connectFresh', 'updates.note.noRunnerNotice', 'updates.note.singleDevice']),
  // 0.1.112 — limitNotice: 내 에이전트가 사용 한도로 답 못 하면 러너·해제 시각·할 일 안내(#1049) · fallbackOrder: 대체 러너로 넘어간 뒤 사용 한도면 순서 안내(#1051) · idleLess: 쉬는 동안 서버 요청 줄임, 첫 알림 약 30초 늦어질 수 있음(#1050)
  '0.1.112': Object.freeze(['updates.note.limitNotice', 'updates.note.fallbackOrder', 'updates.note.idleLess']),
  // 0.1.113 — msgrArchive: 메신저가 일시 중단된 동안 메신저 기록을 이 기기 Argo 보관 폴더로 한 번 복사, 끝나면 설정 › 연결에서 보관 폴더 열기(#1061 출시 알림 카드의 '옮겨진 메신저 기록' 줄), 기기 사이 동기화 없음, 에이전트 기억과 섞이지 않음(#1056) · msgrPausedQuiet: 일시 중단 동안 메신저 서버 확인을 30분에 한 번으로, 다시 열린 뒤 30분 안에 원래대로(#1055) · msgrPausedSettings: 일시 중단 동안 설정에서 메신저 항목을 숨기고 출시 알림 신청과 옮겨 둔 기록 폴더 열기만(#1061 — #1059의 '쉬는 중' 표시를 대신)
  '0.1.113': Object.freeze(['updates.note.msgrArchive', 'updates.note.msgrPausedQuiet', 'updates.note.msgrPausedSettings']),
  // 0.1.114 — freeLocal: 무료는 이 기기에서만(로그인·플랜 확인 말고 클라우드 호출 0, 루틴·텔레그램은 이 기기에서, 메신저 연결은 Pro — #1109·#1110) · proQuota: Pro 클라우드 5GB, 80%부터 안내, 가득 차면 새 업로드만 멈춤(#1109·#1110)
  '0.1.114': Object.freeze(['updates.note.freeLocal', 'updates.note.proQuota']),
  // 0.1.115 — msgr2Ready: 새 메신저(v2)와 연결할 준비 — 메신저가 열리면 이 버전 그대로 씀(#1128, 공개 전에는 운영 스위치로 멈춤) · freeNoMsgrServer: 무료 계정은 메신저 서버에 아무것도 저장하지 않음(#1128·201700) · connStability: 연결 안정성과 보안 개선(#1107·#1036·#1111)
  '0.1.115': Object.freeze(['updates.note.msgr2Ready', 'updates.note.freeNoMsgrServer', 'updates.note.connStability']),
  // 0.1.116 — orgMemorySplit: 조직 방 대화를 개인 기억에 섞지 않고 조직 칸에, 조직을 나가면 이 PC에서 회수(#1145·#1144)
  '0.1.116': Object.freeze(['updates.note.orgMemorySplit']),
  // 0.1.117 — syncLighter: 이 PC만 바뀐 동기화 주기에 회사 목록을 다시 받지 않음(#1148) · teamRoomPrivacy: 팀 방 지시·결재 원문을 활동 기록에 남기지 않음(#1150·#1153)
  '0.1.117': Object.freeze(['updates.note.syncLighter', 'updates.note.teamRoomPrivacy']),
  // 0.1.118 — memoryKeep: 기억 정리가 주제 노트를 덮을 때 옛 결론을 합쳐 남기고 덮기 전 사본을 둠(#1170) · msgrShellApproval: 메신저 지시의 위험한 명령은 주인 결재, 구글 계정으로 연결한 Gemini·Antigravity(CLI)는 메신저 지시에서 명령 실행 끔(#1171·#1172) · agentOnline: 메신저에 에이전트 켜짐 표시를 본체 켜짐 신호로(#1164)
  '0.1.118': Object.freeze(['updates.note.memoryKeep', 'updates.note.msgrShellApproval', 'updates.note.agentOnline']),
  // 0.1.119 — connectorOpen: 커넥터 '연결'이 앱에서 시스템 브라우저로 열림(#1180) · msgrV2Settings: 설정 › 연결·에이전트 상태가 새 메신저 기준(#1180)
  '0.1.119': Object.freeze(['updates.note.connectorOpen', 'updates.note.msgrV2Settings']),
  // 0.1.120 — msgrLinkStatus: 러너 감지 초과 뒤 재등록·기기 폐기 뒤 재연결·설정에 실제 연결 상태(#1186) · syncStatus: 앱 로그인 게스트 회사 귀속·로그인 뒤 동기화 시작·동기화 카드 진단(#1183) · diagLogs: 출시 빌드 진단 로그와 폴더 열기(#1184)
  '0.1.120': Object.freeze(['updates.note.msgrLinkStatus', 'updates.note.syncStatus', 'updates.note.diagLogs']),
  // 0.1.121 — syncUnstuck: 남은 옛 연결 자격 파일·미래 시각 잠금 때문에 멈춰 있던 기기 간 동기화가 스스로 다시 돎(fix/sync-stuck-selfheal)
  '0.1.121': Object.freeze(['updates.note.syncUnstuck']),
  // 0.1.122 — 0.1.121은 공개하지 않음(가짜 서버 E2E에서 옛 판 프로세스가 남은 자격으로 잠금을 쥔 경우가 안 풀림). 같은 안내를 다시 싣는다: syncUnstuck(#1189·#1190 — 옛 판·멈춘 잠금 회수, 멈춘 사이클 감시, 귀속 대기)
  '0.1.122': Object.freeze(['updates.note.syncUnstuck']),
  // 0.1.123 — syncUnstuck(같은 문구 재사용 — i18n 공용 파일을 건드리지 않으려고): 앱 창을 닫고 터미널(argo)만 쓰는 PC에서도 기기 간 동기화가 돎(#1192)
  '0.1.123': Object.freeze(['updates.note.syncUnstuck']),
  // 0.1.124 — 0.1.123은 공개하지 않음(범프 뒤 #1195·#1196·#1197이 들어와 번호를 올림). syncUnstuck(같은 문구 재사용 — i18n 공용 파일을 건드리지 않으려고): 0.1.123의 앱을 닫고 터미널(argo)만 쓰는 PC 동기화(#1192)
  //   + 셸에 남은 ARGO_SYNC=0 때문에 데스크톱 앱의 동기화가 시작되지 않던 것(정책 A #1196, 꺼진 이유 표시 #1195). #1197(텔레그램 클레임 다시 쓰기 비용)은 사용자 화면 변화가 없어 안내하지 않음
  '0.1.124': Object.freeze(['updates.note.syncUnstuck']),
  // 0.1.125 — autoUpdate: 앱이 새 판을 스스로 받아 작업이 없을 때 설치·재시작(#1206, 끄는 파일 ~/.argo/auto-update-off) · 리스 읽기·갱신 간격 조정(#1205)은 사용자 화면 변화가 없어 안내하지 않음
  '0.1.125': Object.freeze(['updates.note.autoUpdate']),
  // 0.1.126 — newModels: Claude Fable 5.2·Haiku 5.5, Codex GPT-6.1 Terra 추가(#1214) · 종료 모델 옮기기는 원격 카탈로그로 이미 반영 · #1209·#1210 수정은 화면 변화가 작아 안내하지 않음
  '0.1.126': Object.freeze(['updates.note.newModels']),
  // 0.1.127 — antigravityModels: Antigravity 새 모델 19종(Gemini 4 Neon·Carbon·Hydrogen·Orchestrator·Claude 5.5), 옛 모델은 Hydrogen으로(#1217)
  '0.1.127': Object.freeze(['updates.note.antigravityModels']),
  // 0.1.128 — antigravityTerminal: Antigravity 상위 모델이 터미널을 쓰려다 「빈 응답」으로 끝나던 문제(#1219)
  '0.1.128': Object.freeze(['updates.note.antigravityTerminal']),
  // 0.1.129 — cliUpdateFire: argo update·상주 자동 업데이트(#1222, ARGO_AUTO_UPDATE=0으로 끔), argo fire·agents·agent(#1223), Windows 메신저 첨부 파일 ID 검사(#1222) · 랜딩(#1221)은 앱 밖이라 안내하지 않음
  '0.1.129': Object.freeze(['updates.note.cliUpdateFire']),
  // 0.1.130 — aimeeLook(#1232~#1239), groundMemory(#1241·#1243), claudeApiSplit(#1242)
  '0.1.130': Object.freeze(['updates.note.aimeeLook', 'updates.note.groundMemory', 'updates.note.claudeApiSplit']),
  // 0.1.131 — syncManifestRecover: 원격 매니페스트 본문이 사라져 동기화가 멈춘 회사를 이 기기 기록으로 다시 잇는다(#1248) · 메일 화면 import 수정(#1244)은 사용자 문구 없음
  '0.1.131': Object.freeze(['updates.note.syncManifestRecover']),
  // 0.1.132 — runnerCliUpdate: 러너 CLI 개별 업데이트·새 모델·단종 모델 자동 반영(#1250), syncDeleteHold: 한꺼번에 50개 이상 사라진 파일의 클라우드 삭제 30분 보류(#1251)
  '0.1.132': Object.freeze(['updates.note.runnerCliUpdate', 'updates.note.syncDeleteHold']),
  // 0.1.133 — syncDeleteHold2h: 대량 삭제 보류를 30분에서 2시간으로 늘리고 폴더별로 센다(#1254)
  '0.1.133': Object.freeze(['updates.note.syncDeleteHold2h']),
});

export function stableVersion(value) {
  return typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
    && value.split('.').every((part) => Number.isSafeInteger(Number(part)));
}

export function updateNotesFor(current, bundleVersion) {
  if (!stableVersion(current) || !stableVersion(bundleVersion) || current !== bundleVersion) return [];
  return Object.hasOwn(UPDATE_NOTES, current) ? UPDATE_NOTES[current] : [];
}

/** 이번 실행에 안내를 꺼낼지(접힌 칩으로 시작). 입력 중(editing)은 조건이 아니다 — 칩은 상단바 안에 있어 아무것도 덮지 않는다.
    대화 화면은 열자마자 입력창에 포커스를 주므로, 입력 중에 미루면 업데이트 뒤 대화 화면으로 다시 열린 앱에서 칩이 입력창을
    떠날 때까지 안 나왔다(0.1.96 rc 실측). 덮을 수 있는 알약·펼친 카드는 updateNotesView가 입력 중에 미룬다. */
export function shouldShowUpdateNotes({ current, bundleVersion, ready, loaded, ackVersion = null,
  dismissed = false, blocked = false, hidden = false, overlay = false }) {
  return !!(ready && loaded && !dismissed && !blocked && !hidden && !overlay
    && updateNotesFor(current, bundleVersion).length
    && (!stableVersion(ackVersion) || cmpVersion(current, ackVersion) > 0));
}

/** 꺼낸 안내를 지금 어떤 모양으로 그릴지 — 'chip'(상단바 자리 있음, 접힘) · 'pill'(자리 없음, 접힘) · 'card'(펼침·오류) · null.
    칩만 입력 중에도 보인다. 알약·카드는 떠 있어 입력창·보내기 버튼을 덮을 수 있어 입력·오버레이·숨김 중에는 그리지 않는다. */
export function updateNotesView({ hasChipHost = false, expanded = false, errorOnly = false, error = '',
  hidden = false, editing = false, overlay = false } = {}) {
  const collapsed = !expanded && !errorOnly && !error;
  if (collapsed && hasChipHost) return 'chip';
  if (hidden || editing || overlay) return null;
  return collapsed ? 'pill' : 'card';
}

/** 이번 업데이트 안내(칩)를 띄우지 않는 때 — 회사 정보를 아직 못 받았거나(받는 중·없음·불러오기 실패), 작업 독·피드백·팀 이름 입력창이 열려 있거나,
    앱 업데이트 확인·설치 중일 때. 실행 중인 턴은 조건이 아니다(UM1): 칩은 아무것도 덮지 않는 상단바 안의 작은 알약인데 턴마다 사라졌다 생기면
    그때마다 상단바 폭이 바뀌어 다른 칩과 검색칸이 흔들렸다. */
export function updateNotesBlocked({ data, tasks, dockOpen, fbOpen, renameTeam, updPhase }) {
  return !data || !!data.missing || !!data.loadError || !tasks || !!dockOpen || !!fbOpen || renameTeam != null || ['checking', 'installing', 'ready'].includes(updPhase);
}

/** 안내 카드가 떠 있는 동안 사용자가 입력을 시작하면 이번 실행에서는 접는다 — 숨겼다가 입력을 마치고(blur) 다시
    그리면 보내기 버튼으로 가는 클릭 사이에 카드가 끼어들어 클릭을 먹었다(UX-A01, 2026-10-05). 저장 중에는 접지 않는다. */
export function shouldAutoDismissUpdateNotes({ visible = false, editing = false, saving = false } = {}) {
  return !!(visible && editing && !saving);
}

/** 펼친 카드 자리 — 회사 화면은 본문 맨 위에 자리(layout.jsx #argo-update-notes-slot)가 있어 카드를 그 안에 흐름대로 놓는다.
    아래 내용을 밀어낼 뿐 어떤 버튼도 덮지 않는다(T6 발견 2026-10-05: 상단바 아래 떠 있던 카드가 데크 '설정에서 연결하기'를 덮었다).
    자리가 없는 화면에서만 떠 있는 카드로 남는다. */
export const UPDATE_NOTES_SLOT_ID = 'argo-update-notes-slot';
export const UPDATE_NOTES_INLINE_STYLE = Object.freeze({
  width: '100%', margin: '0 0 16px', scrollMarginTop: 72, display: 'flex', flexDirection: 'column', overflowWrap: 'anywhere',
  background: 'var(--card)', color: 'var(--fg)',
});
export function updateNotesCardPlacement(slot) {
  return slot ? { inline: true, host: slot } : { inline: false, host: null };
}

/** 입력창을 떠난 뒤 카드를 그리기까지 기다리는 시간 — 입력창 → 버튼으로 포커스가 옮겨지는 그 클릭 도중에 카드가 생기지 않게. */
export const UPDATE_NOTES_BLUR_SETTLE_MS = 1500;

export function isEditingElement(element) {
  return !!element && (/^(INPUT|TEXTAREA)$/i.test(element.tagName ?? '')
    || element.isContentEditable === true);
}

async function nativeInvoke(command, args) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(command, args);
}

// Native errors must reach the UI, never fall back to a different browser-origin marker.
export async function readUpdateNotesVersion({ isApp, invoke = nativeInvoke, storage } = {}) {
  const value = isApp ? await invoke('read_update_notes_version')
    : (storage ?? globalThis.localStorage).getItem(UPDATE_NOTES_STORAGE_KEY);
  if (isApp && value !== null && !stableVersion(value)) throw new Error('Invalid native acknowledgement');
  return stableVersion(value) ? value : null;
}

export async function acknowledgeUpdateNotesVersion(version, { isApp, invoke = nativeInvoke, storage } = {}) {
  if (!stableVersion(version) || !Object.hasOwn(UPDATE_NOTES, version)) throw new Error('No update notes for this version');
  if (isApp) {
    const saved = await invoke('acknowledge_update_notes_version', { version });
    if (!stableVersion(saved) || cmpVersion(saved, version) < 0) throw new Error('Native acknowledgement was not saved');
  }
  else {
    const target = storage ?? globalThis.localStorage;
    const previous = target.getItem(UPDATE_NOTES_STORAGE_KEY);
    if (!stableVersion(previous) || cmpVersion(version, previous) > 0) target.setItem(UPDATE_NOTES_STORAGE_KEY, version);
  }
}

/** 닫기(×) — 같은 버전에서는 다시 띄우지 않도록 확인 기록을 남긴다(UX-A01: 닫아도 다음 실행에 또 떴다).
    기록이 실패하면 false — 호출부는 이번 실행에서만 접는다(실패를 확인 성공으로 꾸미지 않는다). */
export async function closeUpdateNotes(version, { ack = acknowledgeUpdateNotesVersion, ...options } = {}) {
  try { await ack(version, options); return true; } catch { return false; }
}
