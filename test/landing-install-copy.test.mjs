// 랜딩 리눅스 설치 안내(landing/lib/i18n.jsx 'install.note.linux')가 install.sh의 실제 기본 동작과 맞는지 잠근다(H22 3).
// 전에는 '리눅스(x86_64) 서버에 상주 서비스로 설치됩니다'라고 적었지만, 기본 실행(계정 모드)은 argo 명령만 설치한다 —
// 로그인 뒤 `argo service install`을 따로 실행해야 상주한다. 안내 문구와 스크립트가 어긋나면 이 테스트가 빨강이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const note = () => {
  const m = /'install\.note\.linux':\s*\[\s*'([^']*)',\s*'([^']*)',?\s*\]/.exec(read('landing/lib/i18n.jsx'));
  assert.ok(m, "landing/lib/i18n.jsx에 'install.note.linux': ['ko', 'en'] 항목이 있다");
  return { ko: m[1], en: m[2] };
};
/** install.sh의 계정 모드 블록(새 설치의 기본) — `if [ "$LOCAL" = 0 ]; then` 부터 그 블록의 `exit 0` 까지. */
const accountBlock = () => {
  const sh = read('scripts/install.sh');
  const start = sh.indexOf('# ─── 계정 모드 — argo 명령만 설치');
  assert.ok(start > 0, '계정 모드 블록 표지가 있다');
  const end = sh.indexOf('  exit 0\nfi', start);
  assert.ok(end > start, '계정 모드 블록이 exit 0으로 끝난다');
  return sh.slice(start, end);
};

test('랜딩 리눅스 안내 — 기본 설치가 하는 일(argo 명령 설치)과 상주 등록을 따로 하는 명령(argo service install)을 둘 다 정확히 말한다(ko·en)', () => {
  const { ko, en } = note();
  for (const [lang, text] of [['ko', ko], ['en', en]]) {
    assert.match(text, /argo service install/, `${lang}: 상주는 argo service install로 따로 등록한다고 알린다`);
    assert.match(text, /x86_64/, `${lang}: 지원 아키텍처`);
    assert.match(text, /Node\.js 22/, `${lang}: argo 명령은 Node.js 22 이상이 필요하다`);
    assert.match(text, /systemd/, `${lang}: systemd가 필요하다`);
  }
  assert.doesNotMatch(ko, /상주 서비스로 설치/, '설치 명령 한 줄이 상주 서비스를 만든다는 옛 문구가 없다');
  assert.doesNotMatch(en, /as a self-healing service|installs as a .*service/i, '옛 영어 문구가 없다');
  assert.match(ko, /argo 명령을 설치/, 'ko: 설치되는 것은 argo 명령');
  assert.match(en, /Installs the argo command/, 'en: 설치되는 것은 argo 명령');
  assert.match(ko, /같은 명령 재실행/, 'ko: 업데이트 안내는 그대로');
  assert.match(en, /Re-run the same line to update/, 'en: 업데이트 안내는 그대로');
});

test('랜딩 리눅스 안내 ↔ install.sh — 안내가 말하는 사실이 스크립트에 그대로 있다(어긋나면 안내를 고친다)', () => {
  const sh = read('scripts/install.sh');
  assert.match(sh, /NODE_MAJOR" -ge 22 \] \|\| die "argo 명령은 Node\.js 22 이상/, '계정 모드(기본)는 Node.js 22 이상을 요구한다');
  assert.match(sh, /command -v systemctl >\/dev\/null \|\| die/, 'systemd가 없으면 설치하지 않는다');
  assert.match(sh, /aarch64\) die "arm64는 후속 지원 예정/, 'x86_64만 설치한다(arm64는 거절)');
  const block = accountBlock();
  assert.match(block, /\$RUN_CMD service install/, '설치 끝에 상주 등록 명령(argo service install)을 안내한다');
  assert.doesNotMatch(block, /enable argo\.service|start argo\.service|argo\.service\.new/, '기본 설치(계정 모드)는 상주 서비스를 만들지도 켜지도 않는다');
  assert.match(sh, /LOCAL=0\nfor arg in "\$@"/, '--local 없이 실행하면 계정 모드가 기본이다');
});

// ── 맥·윈도우 「앱 / CLI만」(2026-12-01) — CLI만 안내가 실제 스크립트(install.sh Darwin 갈래·install.ps1)와 맞는지 잠근다.
// 업데이트 안내는 지금 사실인 「같은 명령 재실행」(두 스크립트가 끝에 "업데이트: 설치 명령을 다시 실행"을 낸다).
const i18nNote = (key) => {
  const esc = key.replace(/\./g, '\\.');
  const m = new RegExp(`'${esc}':\\s*\\[\\s*'((?:[^'\\\\]|\\\\.)*)',\\s*'((?:[^'\\\\]|\\\\.)*)',?\\s*\\]`).exec(read('landing/lib/i18n.jsx'));
  assert.ok(m, `landing/lib/i18n.jsx에 '${key}': ['ko', 'en'] 항목이 있다`);
  return { ko: m[1], en: m[2].replace(/\\'/g, "'") };
};

test('랜딩 설치 섹션 — 맥·윈도우에 「앱 / CLI만」이 있고 기본은 앱(예전 명령 그대로), CLI만은 공식 단독 설치 스크립트를 보인다', () => {
  const src = read('landing/components/InstallSection.jsx');
  assert.match(src, /useState\('app'\)/, '기본 선택은 앱이다(예전 동작 유지)');
  assert.match(src, /cli: `curl -fsSL \$\{BASE\}\/install\.sh \| bash`/, '맥 CLI만 = install.sh(Darwin이면 argo 명령 단독 설치)');
  assert.match(src, /cli: `irm \$\{BASE\}\/install\.ps1 \| iex`/, '윈도우 CLI만 = install.ps1');
  assert.equal((src.match(/^\s+cli: `/gm) || []).length, 2, '선택은 맥·윈도우 둘에만 있다(리눅스는 원래 CLI)');
  assert.match(src, /navigator\.clipboard\.writeText\(cmd\)/, '복사는 지금 보이는 명령(앱/CLI 선택 반영)을 복사한다');
  assert.match(src, /dmg && open \/tmp\/argo\.dmg`/, '맥 앱 명령은 그대로');
  assert.match(src, /argo-windows-setup\.exe -OutFile/, '윈도우 앱 명령은 그대로');
  assert.match(read('landing/lib/downloads.js'), /export const BASE = 'https:\/\/github\.com\/beyondworks\/argo-agent\/releases\/latest\/download'/, '링크 단일 출처 BASE');
  assert.match(read('scripts/install.ps1'), /irm https:\/\/github\.com\/beyondworks\/argo-agent\/releases\/latest\/download\/install\.ps1 \| iex/, 'install.ps1 사용법이 랜딩과 같은 주소다');
  for (const k of ['install.mode.label', 'install.mode.app', 'install.mode.cli']) {
    assert.match(read('landing/lib/i18n.jsx'), new RegExp(`'${k.replace(/\./g, '\\.')}':\\s*\\['[^']+',\\s*'[^']+'\\]`), `${k}: ko·en 둘 다 있다`);
  }
});

test('랜딩 맥 앱 안내 ↔ 맥 앱 명령 — 명령이 칩(uname -m)으로 Apple Silicon·Intel dmg를 고르므로 안내도 두 칩을 말한다(ko·en)', () => {
  const src = read('landing/components/InstallSection.jsx');
  assert.match(src, /argo-macos-\$\(\[ "\$\(uname -m\)" = arm64 \] && echo apple-silicon \|\| echo intel\)\.dmg/, '맥 앱 명령은 arm64면 apple-silicon, 아니면 intel dmg를 받는다');
  const dl = read('landing/lib/downloads.js');
  assert.match(dl, /argo-macos-apple-silicon\.dmg/, '실리콘 dmg 자산 이름');
  assert.match(dl, /argo-macos-intel\.dmg/, '인텔 dmg 자산 이름');
  const { ko, en } = i18nNote('install.note.mac');
  for (const [lang, text] of [['ko', ko], ['en', en]]) {
    assert.match(text, /Apple Silicon/, `${lang}: Apple Silicon`);
    assert.match(text, /Intel/, `${lang}: Intel`);
  }
  assert.match(ko, /칩/, 'ko: 내 맥 칩에 맞는 앱'); assert.match(en, /for your Mac's chip/, 'en: for your Mac\'s chip');
  assert.doesNotMatch(ko, /최신 Apple Silicon 앱/, '옛 문구(실리콘만 받는다는 말)가 없다');
  assert.doesNotMatch(en, /latest Apple Silicon app/, '옛 영어 문구가 없다');
});

test('랜딩 맥 CLI만 안내 ↔ install.sh Darwin 갈래 — 앱 없이 argo 명령만, 칩 둘, Node 포함, 해시 확인, 앱이 있으면 거부, 업데이트는 재실행(ko·en)', () => {
  const { ko, en } = i18nNote('install.note.mac.cli');
  assert.match(ko, /argo 명령만 설치/); assert.match(en, /Installs just the argo command, no Argo app/);
  for (const [lang, text] of [['ko', ko], ['en', en]]) {
    assert.match(text, /Apple Silicon/, `${lang}: 애플 실리콘`);
    assert.match(text, /Intel/, `${lang}: 인텔`);
    assert.match(text, /Node\.js/, `${lang}: Node.js 포함`);
  }
  assert.match(ko, /해시 확인/); assert.match(en, /hash-checked/);
  assert.match(ko, /앱이 이미 있으면 설치하지 않/); assert.match(en, /already installed it stops/);
  assert.match(ko, /같은 명령 재실행/); assert.match(en, /Re-run the same line to update/);
  assert.doesNotMatch(ko + en, /argo update/, '아직 없는 업데이트 명령을 안내하지 않는다');

  const sh = read('scripts/install.sh');
  const start = sh.indexOf('install_macos() {');
  const end = sh.indexOf('\n}\nif [ "$(uname -s)" = Darwin ]; then install_macos; exit 0; fi', start);
  assert.ok(start > 0 && end > start, 'install.sh에 맥 갈래(install_macos)가 있고 Darwin이면 그 갈래로 끝난다');
  const mac = sh.slice(start, end);
  assert.match(mac, /arm64\) plat=macos-arm64 ;; x86_64\) plat=macos-x64/, '애플 실리콘·인텔 둘 다 설치한다');
  assert.match(mac, /die "Argo 데스크톱 앱이 설치돼 있습니다/, '앱이 설치돼 있으면 설치하지 않는다');
  assert.match(mac, /\.sha256" -o "\$TMP\/cli\.sha256" \|\| die/, '해시 파일이 없으면 설치하지 않는다');
  assert.match(mac, /\[ "\$want" = "\$got" \] \|\| die/, '해시가 다르면 설치하지 않는다');
  assert.match(mac, /\[ -x "\$CANDIDATE\/node" \]/, '자산에 node가 들어 있다(따로 Node.js를 깔 필요 없음)');
  // 설치 끝 안내는 argo update(#1222) — 같은 명령을 다시 실행해도 업데이트되는 것은 그대로라 랜딩 문구(재실행)도 사실이다
  assert.match(mac, /업데이트: \$run_cmd update/, '끝 안내는 argo update');
});

test('랜딩 윈도우 CLI만 안내 ↔ install.ps1 — 앱 없이 argo 명령만, x64, Node 포함, 해시 확인, 사용자 PATH, 앱이 있으면 거부, 업데이트는 재실행(ko·en)', () => {
  const { ko, en } = i18nNote('install.note.win.cli');
  assert.match(ko, /argo 명령만 설치/); assert.match(en, /Installs just the argo command, no Argo app/);
  for (const [lang, text] of [['ko', ko], ['en', en]]) {
    assert.match(text, /x64/, `${lang}: x64`);
    assert.match(text, /Node\.js/, `${lang}: Node.js 포함`);
    assert.match(text, /PATH/, `${lang}: 사용자 PATH에 추가`);
  }
  assert.match(ko, /해시 확인/); assert.match(en, /hash-checked/);
  assert.match(ko, /앱이 이미 있으면 설치하지 않/); assert.match(en, /already installed it stops/);
  assert.match(ko, /같은 명령 재실행/); assert.match(en, /Re-run the same line to update/);
  assert.doesNotMatch(ko + en, /argo update/, '아직 없는 업데이트 명령을 안내하지 않는다');

  const ps = read('scripts/install.ps1');
  assert.match(ps, /'AMD64' \{ \$plat = 'windows-x64' \}/, 'x64를 설치한다');
  assert.match(ps, /'ARM64' \{ Fail /, 'ARM64는 거절한다');
  assert.match(ps, /com\.beyondworks\.argo\\cli-install\.json'\)\) \{\s*Fail /, '앱이 설치돼 있으면 설치하지 않는다');
  assert.match(ps, /\$want -ne \$got\) \{ Fail /, '해시가 다르면 설치하지 않는다');
  assert.match(ps, /\$node = Join-Path \$cand 'node\.exe'/, '자산에 node.exe가 들어 있다');
  assert.match(ps, /HKCU:\\Environment/, '사용자 PATH(HKCU)에 추가한다');
  assert.match(ps, /:\s*argo update\s*\(/, '끝 안내는 argo update(#1222 — 새 판이면 실행할 설치 명령을 알려 준다)');
});
