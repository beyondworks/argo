# CLAUDE.md에서 옮긴 절 (2026-12-11)

`CLAUDE.md`를 15줄로 줄이면서, 맞는 스킬이 없는 절을 원문 그대로 이 파일로 옮겼다(원문: main 7dedf861 판의 `CLAUDE.md`). 출하·발행 절차는 Claude 스킬 `argo-ship-gate`·`argo-release`·`argo-resident-deploy`·`argo-messenger-release`·`argo-messenger-ios-store`·`argo-pg-drill`(맥 two `~/Tools/skills/claude/<이름>/`, 맥 one `~/.claude/skills/<이름>/`)로 옮겼다.

## 머신 (맥 one / 맥 two)

| | 맥 one (`/Users/yoogeon`, 서버 겸 개발) | 맥 two (`/Users/leankim`, 개발) |
|---|---|---|
| 개발·테스트 | 된다 | 된다: `npm test`, `npm run test:pg`(Homebrew `postgresql@14`), Rust로 Tauri 빌드 |
| 상주 서버 :3001 (launchd) | 있다 | 없다. dev 서버는 임시 `ARGO_ROOT`와 다른 포트로 띄운다 |
| 발행(데스크톱 공증·`ios-store.mjs`·Xcode 전체) | 여기서만 | 하지 않는다 |
| 라이브 DB 적용(`msgr-live-apply.sh`)·`db-health.sh`·엣지 배포 | 여기서만 | 하지 않는다 |
| git | 기능 브랜치 커밋·푸시, 병합 | 기능 브랜치 커밋·푸시까지 |

맥 two에서 발행·운영 반영이 필요하면 맥 one 세션에 메시지로 넘긴다.

## 규칙 강제 장치 (2026-10-12)

| 규칙 | 막는 장치 |
|---|---|
| PR 본문: 영향 반경·분리 검수·경우 표·부하(분당)·메신저 390/1280/880·러너별 검증, 코드 PR은 요청자·Testing·Risk(위험도 0/1/2)·How to revert | `.github/workflows/pr-rules.yml` + `scripts/pr-rules-check.mjs`(바뀐 파일에 따라 해당 절이 비면 실패, 템플릿 `.github/pull_request_template.md`) |
| `window.confirm/prompt` 금지, 마이그레이션 버전 중복, 새 마이그레이션의 `storage.objects`·기억 데이터 SQL 삭제 금지(`-- rule-ok:` 예외) | `test/rule-gates.test.mjs`(CI `npm test`) |
| 오피스 재유입 금지(2026-10-16 분리) | `test/core-office-removed.test.mjs`(CI `npm test`) |
| 맥 two에서 라이브 DB 적용·iOS 발행 금지 | `scripts/msgr-live-apply.sh`·`apps/messenger/scripts/ios-store.mjs` 첫머리(exit 5) |
| 라이브 적용은 main과 같은 파일만 | `msgr-live-apply.sh` 검문 |
| 시크릿 평문 커밋 금지 | `.githooks/pre-commit`(`npm install`이 켬) |
| deep-link 스킴·벤더 도구 정의 | `ios-store.test.mjs`·`native-tool-schema.test.mjs`·`test/helpers/strict-vendor.mjs` |
| 발행 전 맥 업데이트 경로 | `update-path-gate.yml` |

장치가 없는 판단 규칙(North Star 역대조, 소비자 전수 수색, 심각도, 안심 문장 금지, 게이트 A·B 실행, 검수 환경 반영, 본체·메신저 발행 분리)은 분리 검수가 PR의 "검수" 절에서 확인한다. 규칙 문장을 바꾸면 위 장치도 같은 PR에서 고친다.

이 표의 규칙 문장은 이제 `argo-ship-gate` 스킬의 `references/argo-claude-md-20261211.md`에 있다(2026-12-11).

## 보안·데이터 판정 (2026-08-19, 위반 금지)

1. 사고 조사 중 안심시키는 문장을 먼저 쓰지 않는다. 말할 수 있는 것은 "검사한 표면에서 발견 안 됨"뿐이다.
2. 검사한 표면과 안 본 표면을 같이 적는다: 추적본 grep(HEAD)·`git log --all -S`(패턴별)·`public` 스키마·Storage 버킷 정책·엣지 펑션·예비 프로젝트(qbwr)·설치 번들·공개 레포·README 링크·랜딩 배포물.
3. 시크릿은 패턴별로 각각 본다: JWT(eyJ)·`postgresql://`·`sk-`·`re_`·webhook secret·private key.
4. 중요도 순서는 고객 데이터가 사는 곳 → 자격증명 → 공개 노출면이다.

## UI 규칙

- **다국어(2026-07-10, 위반 금지).** 모든 UI 문자열은 `app/i18n.jsx` 사전(`t`)으로만 넣고 새 화면은 지시가 없어도 ko·en 둘 다 등록한다. 한국어 모드는 고유명사(Argo, Claude 등)를 빼고 마이크로라벨까지 한글. 언어 전환은 `cmd+/`, 상태는 localStorage `argo-lang`.
- **삭제류 액션.** 크루 해고·회사 보관 등은 `ui.jsx`의 `DangerModal`(이름 입력 + 확인 문구)을 쓴다. `window.confirm`/`window.prompt`는 Tauri에서 동작하지 않아 금지.
