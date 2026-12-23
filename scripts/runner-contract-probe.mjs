#!/usr/bin/env node
// 러너 계약 프로브 — codex 핀 승격(CODEX_PIN 변경)의 필수 관문.
//
// 왜: 벤더 CLI는 우리 API가 아니다 — 의미가 무통보로 바뀐다(실사고 2026-08-25: code_mode_host가
// 0.147 폴백 → 0.148+ fail-closed로 바뀌어 전 사용자 도구 잠김. 실측 2026-08-28: 0.149.1이
// wire_api="chat"을 제거 — 구계약 기준 통합이 그대로 깨짐). 이 프로브는 Argo가 의존하는 계약면을
// 실행으로 검증한다. 승격 절차: CODEX_PIN을 올리기 전, 새 바이너리로 이 스크립트가 초록이어야 한다.
//
// 사용: node scripts/runner-contract-probe.mjs [codex-바이너리-경로]
//   기본 대상 = 이 핀의 관리본(~/.argo/tools/codex-cli-<핀>/codex — codexToolDirFor). 실자격 불필요 — 가짜 auth.json + 로컬 목
//   모델(Responses SSE)로 승인 왕복까지 오프라인 검증한다(구독·한도·과금 무관).
//
// 검증 계약면(2026-08-28 스파이크 실측으로 확정):
//   C1. --version 부팅
//   C2. exec 표면 — externalExec가 쓰는 플래그(--sandbox danger-full-access·--output-last-message)
//   C3. app-server 프로토콜 스키마 — 엔진 하네스 설계가 딛는 메서드 존재
//       (initialize·thread/start·turn/start·item/commandExecution/requestApproval·account/rateLimits/read)
//   C4. 승인 왕복 실행 — 목 모델의 exec_command 호출이 승인 요청으로 클라이언트에 오고,
//       decline이 실행을 실제로 막고(파일 미생성), accept가 실행한다(파일 생성). fail-closed 방향까지.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexToolDirFor } from '../src/runners/codex.mjs';
import { runCodexContract } from '../src/runners/codex-contract.mjs';

const BIN = process.argv[2] || join(codexToolDirFor(homedir()), process.platform === 'win32' ? 'codex.exe' : 'codex');
console.log(`## 대상: ${BIN}`);
const { ok, results } = await runCodexContract(BIN, { onCheck: (id, pass, detail) => console.log(`${pass ? 'PASS' : 'FAIL'} ${id}${detail ? ` — ${detail}` : ''}`) });
console.log(`\n## ${ok ? 'PASS' : 'FAIL'} — ${results.filter((r) => r.ok).length}/${results.length}`);
process.exit(ok ? 0 : 1);
