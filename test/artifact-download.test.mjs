// 산출물 클릭 다운로드 회귀 — 데스크톱 웹뷰(WKWebView/WebView2)는 a[download]가 무동작이라
// (실사용 제보 2026-08-07) Tauri IPC 저장 경로가 필요하다. 클라 컴포넌트·라우트는 next 의존으로
// node 테스트에서 임포트 불가 — 배선을 소스 앵커로 잠근다(runners-facade 앵커와 같은 집 관례).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const at = (rel) => readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('files 라우트: download=1이면 attachment(RFC 5987 filename*) + 오피스 MIME 등재', async () => {
  const src = await at('app/api/companies/[ws]/files/route.js');
  assert.ok(src.includes("searchParams.get('download') === '1'"), 'download 파라미터 분기');
  assert.ok(src.includes("filename*=UTF-8''"), '비ASCII(한글) 파일명 인코딩');
  assert.ok(src.includes('spreadsheetml.sheet'), 'xlsx MIME — 엑셀 산출물 제보의 직접 대상');
  // html은 절대 등재 금지 — text/html로 서빙하면 산출물이 앱 오리진 실행 페이지가 된다(검수 HIGH-1
  // 2026-08-07: 첨부 칩·[[링크]]는 download=1 없이 여는 경로 + CSP unsafe-inline + 텔레그램 .html 수신 경로).
  assert.ok(!/\bhtml:\s*'text\/html/.test(src), 'html MIME 등재 금지 — 같은 오리진 XSS 회귀');
  // 미리보기 경로 보호 — attachment는 파라미터 있을 때만(무조건 붙이면 썸네일·iframe이 다운로드로 변함)
  assert.ok(!/headers = \{[^}]*content-disposition/.test(src), '기본 응답엔 disposition 없음');
});

test('artifactDownload 헬퍼: 데스크톱만 가로채고 IPC save_download로 저장한다', async () => {
  const ui = await at('app/ui.jsx');
  const fn = ui.split('export function artifactDownload')[1]?.split('\n}')[0] ?? '';
  assert.ok(fn, '헬퍼 존재');
  assert.ok(fn.includes('isTauriApp()'), '데스크톱 감지 단일 출처 사용');
  assert.ok(fn.includes('preventDefault'), '앱에서 기본 앵커 차단');
  assert.ok(fn.includes("invoke('save_download'"), 'Rust 저장 커맨드 호출');
  assert.ok(fn.includes('revealItemInDir'), '저장 완료 피드백(파인더/탐색기 하이라이트)');
  // 실패·초과가 조용한 무동작이면 고치려던 증상과 화면이 같다(검수 MEDIUM) — 닫을 수 있는 안내로 알린다.
  // 창을 파일 주소로 항해시키면 안 된다(실사고 2026-09-17: 앱 창이 이미지로 바뀌고 돌아갈 길이 없었다)
  assert.ok(fn.includes('fallback('), '실패 시 안내');
  assert.doesNotMatch(fn, /location\.(href|assign|replace)/, '폴백이 창을 항해시키지 않는다');
  assert.match(ui, /function appNotice\(text\)[\s\S]*?'Escape'[\s\S]*?setTimeout\(done/, '안내는 닫기·ESC·자동 닫힘');
  const portal = ui.split('export function openBillingPortal')[1]?.split('\nexport ')[0] ?? '';
  assert.match(portal, /if \(!isTauriApp\(\)\) \{ window\.location\.href = '\/api\/me\/billing\/portal'; return; \}/, '결제 포털 폴백도 앱에서는 항해하지 않는다(브라우저만)');
  const chips = await at('app/c/[ws]/artifact-chips.jsx');
  assert.match(chips, /return createPortal\(\s*<div className="artifact-viewer"/, '보기 창은 body 포털(유리 테마 fixed 기준 박스 회피)');
  const css = await at('app/globals.css');
  assert.match(css, /\.artifact-viewer > \.card \{[^}]*min-width: 0;[^}]*max-height: calc\(100vh \/ var\(--z, 1\) - 48px\)/, '보기 창 높이는 배율 보정·긴 이름에 안 밀림');
  assert.ok(fn.includes('DOWNLOAD_IPC_CAP'), '대용량 IPC 상한 — 웹뷰 정지 방지');
});

test('배선: 채팅 칩·프리뷰(공용 모듈)·기억 페이지·설정 리포트 4곳이 헬퍼를 지난다', async () => {
  // 칩·프리뷰는 크루 채팅과 회의실이 공유하는 app/c/[ws]/artifact-chips.jsx로 이관(2026-09-02) — 헬퍼 호출은 그 한 곳에만 산다
  const chips = await at('app/c/[ws]/artifact-chips.jsx');
  const crew = await at('app/c/[ws]/crew/[slug]/page.jsx');
  const room = await at('app/c/[ws]/room/page.jsx');
  const vault = await at('app/c/[ws]/vault/page.jsx');
  const settings = await at('app/c/[ws]/settings/page.jsx');
  // 옵시디언 가져오기 카드는 설정·기억 화면이 함께 쓰는 공용 모듈로 옮겼다(유건 2026-12-09 「볼트 가져오기도 이 쪽에 있으면 좋지」) — 리포트 링크는 그 한 곳에 산다
  const importCard = await at('app/c/[ws]/import-card.jsx');
  for (const [name, src] of [['settings', settings], ['vault', vault]]) assert.match(src, /import \{[^}]*\bImportCard\b[^}]*\} from '\.\.\/import-card';/, `${name}: 공용 가져오기 카드를 임포트(사본 금지)`);
  assert.equal((chips.match(/artifactDownload\(/g) ?? []).length, 3, '공용 칩: 칩(미리볼 수 없는 형식) + 프리뷰 노트 + 보기 창 저장 버튼');
  // 칩 클릭 = 열기(유건 2026-09-17: 다운로드만 되고 열리지 않았다) — 미리볼 수 있는 형식은 앱 안 보기 창, 닫기·ESC·바깥 클릭
  assert.match(chips, /previewKind\(rel\) !== 'none' \? \(e\) => \{ e\.preventDefault\(\); setViewing\(rel\); \}/, '미리볼 수 있는 칩은 보기 창');
  assert.match(chips, /function ArtifactViewer[\s\S]*?useEscapeClose\(onClose\)[\s\S]*?onClick=\{onClose\}[\s\S]*?common\.close/, '보기 창은 ESC(공용 층 — 겹친 창은 맨 위만, chat-image-freshness 행동 테스트)·바깥 클릭·닫기 버튼');
  for (const [name, src] of [['crew', crew], ['room', room]]) {
    assert.match(src, /import \{ ArtifactChips \} from '(\.\.\/)+artifact-chips';/, `${name}: 공용 칩을 임포트해야 헬퍼를 지난다(사본 금지)`);
    assert.equal((src.match(/artifactDownload\(/g) ?? []).length, 0, `${name}: 페이지 안 직접 호출 0 — 있으면 공용 모듈과 열람 계약이 갈린다`);
  }
  // 4 = 산출물 파일 행 + 뷰어 MD 버튼 + 오피스 내보내기(docx·xlsx·csv는 한 map이라 호출부 1곳, 2026-08-21)
  //   + 산출물 파일 페이지(FileView)의 받기 버튼(유건 2026-12-09 「산출물 누르면 페이지 열리고 페이지에서 다운로드 받을 수 있게」)
  assert.equal((vault.match(/artifactDownload\(/g) ?? []).length, 4, '기억: 산출물 행 + 뷰어 MD + 오피스 내보내기 + 파일 페이지 받기');
  assert.match(vault, /function FileView[\s\S]*?href=\{`\$\{url\}&download=1`\} download onClick=\{artifactDownload\(url, name\)\}/, '파일 페이지 받기 버튼도 헬퍼를 지나고 href는 서버 강제 다운로드 폴백');
  assert.equal((importCard.match(/artifactDownload\(/g) ?? []).length, 1, '임포트 리포트 링크(공용 가져오기 카드)');
  assert.equal((settings.match(/artifactDownload\(/g) ?? []).length, 0, '설정 페이지 안 직접 호출 0 — 가져오기 카드 사본이 생기면 열람 계약이 갈린다');
  // 브라우저 폴백 — 같은 앵커의 href가 서버 강제 다운로드(&download=1)도 함께 탄다
  for (const [name, src, n] of [['chips', chips, 2], ['vault', vault, 1], ['importCard', importCard, 1]]) {
    assert.ok((src.match(/&download=1/g) ?? []).length >= n, `${name}: href 브라우저 폴백`);
  }
});

test('Rust: save_download 커맨드 등록 + basename 강제(경로 조작 차단)', async () => {
  const rs = await at('src-tauri/src/lib.rs');
  assert.ok(rs.includes('fn save_download('), '커맨드 정의');
  const registered = source => source.match(/\.invoke_handler\s*\(\s*tauri::generate_handler!\s*\[([^\]]*)\]\s*\)/)?.[1].split(',').map(s => s.trim()) ?? [];
  assert.ok(registered(rs).includes('save_download'), 'invoke_handler 등록 — 다른 커맨드가 함께 등록되어도 다운로드는 유지');
  assert.ok(!registered(rs.replace(/generate_handler!\[save_download,/, 'generate_handler![')).includes('save_download'), '다운로드 등록 삭제 변이는 거부');
  assert.ok(rs.includes('.file_name()'), 'basename 강제');
  assert.ok(rs.includes('download_dir()'), 'OS 다운로드 폴더');
  // 이름 후보 소진 시 원본 덮어쓰기 금지(검수 MEDIUM) — 조용한 데이터 유실
  assert.ok(rs.includes('.ok_or_else('), '충돌 후보 소진은 에러로');
  const caps = await at('src-tauri/capabilities/default.json');
  assert.ok(caps.includes('opener:allow-reveal-item-in-dir'), 'reveal 권한 — 없으면 피드백이 조용히 죽는다');
});
