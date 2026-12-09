// 아티팩트 화면 — 왼쪽 레일 「아티팩트」. 대화에서 주고받은 파일·에이전트가 만든 파일 모아 보기, 찾기, 격자/목록, 종류·출처·팀·에이전트·기간 거르기. 화면: app/c/[ws]/artifacts/·artifacts-side.jsx.
export default {
  id: 'artifacts',
  ko: {
    title: '아티팩트 — 에이전트가 만든 파일과 첨부 모아 보기',
    keywords: ['아티팩트', '만든 파일', '첨부 파일', '파일 모아 보기', '이미지', '받기', '다운로드', '원래 대화로 가기', '격자로 보기', '목록으로 보기', '거르기', '산출물 찾기'],
    body: `아티팩트는 대화에서 주고받은 이미지·파일과 에이전트가 만든 파일이 한곳에 모이는 화면입니다. 왼쪽 레일의 "아티팩트"에서 엽니다.

**가운데 화면**
- 위에 "모든 아티팩트"(또는 고른 종류)와 개수가 보입니다.
- 찾기 칸("이름·에이전트·대화 제목으로 찾기")에 적으면 바로 걸러집니다. "찾기 지우기"로 비웁니다.
- 오른쪽 단추로 "격자로 보기"와 "목록으로 보기"를 바꿉니다. 고른 보기는 이 기기에 남습니다.
- 격자: 미리보기, 이름, "출처 · 날짜"가 카드로 보입니다. 출처는 만든 에이전트 이름이거나 "첨부"입니다.
- 목록: 이름·종류·출처·날짜·크기 칸으로 보입니다.
- 항목마다 "원래 대화로 가기"(그 파일이 나온 대화를 엶)와 "받기"(내려받기)가 있습니다.

**열기**
- 이미지를 누르면 크게 보이고, 거기서 "받기"·"닫기"를 합니다.
- 다른 파일은 데스크톱 앱에서는 앱 안 보기 창으로, 브라우저에서는 새 탭으로 열립니다.

**왼쪽 패널(사이드바 자리)**
- 폴더: "모든 아티팩트".
- 종류: 모든 종류·이미지·영상·오디오·PDF·문서·코드·데이터·압축 파일·기타.
- 거르기: 출처(모두·첨부·에이전트가 만든 파일), 팀, 에이전트, 기간(전체 기간·최근 7·30·90일).
- 고른 거르기 값은 화면 주소에 담겨, 새로 고침해도 그대로입니다.

**비었을 때**
- "아직 모인 파일이 없어요"가 보입니다. 대화에서 파일을 주고받거나 에이전트가 파일을 만들면 여기에 모입니다.
- 거르기에 맞는 것이 없으면 "맞는 아티팩트가 없어요"가 보입니다.
- "이 버전은 아티팩트 목록을 아직 지원하지 않아요."가 보이면 이 앱 버전에서는 목록을 불러올 수 없다는 뜻입니다.

**대화 안의 파일 칩**
- 대화에서 에이전트가 만든 파일은 답 아래 "만든 문서" 칩으로도 보입니다(대화창의 카드 도움말). 마크다운은 기억에서, 미리볼 수 있는 파일(이미지·PDF·글)은 보기 창에서 열고, 나머지는 내려받습니다.`,
  },
  en: {
    title: 'Artifacts — files your agents made and attachments, in one place',
    keywords: ['artifacts', 'files made', 'attachments', 'all files', 'images', 'download', 'go to the chat', 'grid view', 'list view', 'filter', 'find outputs'],
    body: `Artifacts collects the images and files exchanged in chats and the files your agents made. Open it from "Artifacts" in the left rail.

**Main area**
- The top shows "All artifacts" (or the chosen type) and a count.
- Type in the search box ("Find by name, agent, or chat title") to filter right away. "Clear search" empties it.
- The buttons on the right switch between "Grid view" and "List view". Your choice is kept on this device.
- Grid: cards with a preview, the name and "source · date". The source is the agent that made it, or "Attached".
- List: columns Name, Type, Source, Date and Size.
- Each item has "Go to the chat" (opens the chat it came from) and "Download".

**Opening**
- Click an image to see it large, with "Download" and "Close".
- Other files open in the in-app viewer in the desktop app, or in a new tab in a browser.

**Left panel (in the sidebar's place)**
- Folders: "All artifacts".
- Types: All types, Images, Video, Audio, PDF, Documents, Code, Data, Archives, Other.
- Filter: Source (All, Attached, Made by agents), Team, Agent, Period (All time, last 7 / 30 / 90 days).
- Your filters are kept in the page address, so they survive a refresh.

**When empty**
- "No files yet" shows. Files appear here once you exchange them in chats or agents make them.
- With no match for the filters it says "No matching artifacts".
- "This version does not support the artifact list yet." means this app version cannot load the list.

**File chips in a chat**
- Files an agent made also show as "Created files" chips under its reply (see the chat cards topic). Markdown opens in Memory, previewable files (images, PDF, text) open in the viewer, and others download.`,
  },
};
