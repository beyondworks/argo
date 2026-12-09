// 기능 라우트 오류 문구 표시 언어 — 공통 가드(#333 L5)의 기능 라우트 확장 후속.
// 잠그는 것:
//  ① apiError — ko 문구는 v0.1.52 출하 프로덕션 문자열 그대로(바이트 동일 = 회귀 0), en은 리터럴
//     고정 + 무한글, errorCode·status 동봉, 미등록 코드는 fail-loud(throw).
//  ② recover 오입력 판별 — openDekWithKek의 코드 오입력 throw가 E2EE_BAD_CODE 코드를 실어,
//     라우트가 문자열 매칭 없이 표시 언어로 다시 그린다(행동 — 옳은 코드는 여전히 열린다).
//  ③ e2ee 라우트 배선(소스) — apiError 코드 실존·전 코드 사용·언어 인자 필수·쿠키 실판독.
//     라우트 실호출은 currentUser의 cookies()가 요청 스코프 밖에서 throw라 불가(connector-catalog
//     프로브 실측 관례) — 소스 배선으로 잠근다.
//  ④ 이관 ko 문구의 사전 밖 재등장 금지 — app/ 전체 error: 리터럴 트립와이어(auth-guard-lang 관례).
//  ⑤ companies GET 실호출 — 프리셋 표시 언어 = ?lang 1순위 · argo-lang 쿠키 폴백 · 무단서 ko.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-apimsg-')); // 워크스페이스 임포트보다 먼저
// AUTH off — companies GET 실호출(⑤)이 가드를 지나 프리셋 본문을 관측하기 위해(마켓 라우트 관례).
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const { API_MSG, apiError } = await import('../app/apimsg.mjs');
const { generateRecoveryCode, deriveRecoveryKek, wrapDekWithKek, openDekWithKek } = await import('../src/e2ee.mjs');

// ── ① apiError 행동 ──────────────────────────────────────────────────────────
// 기대표는 사전(API_MSG)과 독립적으로 고정한다 — 사전을 되비추면 동어반복이라 게이트가 아니다.
// ko는 변경 전 라우트가 실제로 내리던 v0.1.52 프로덕션 문자열(인접 행동 핀 — 바이트 동일해야 회귀 0).
const EXPECT = {
  e2ee_session_required: { status: 401, ko: '기기 연동 세션이 필요합니다 — Argo 앱에서 로그인해 주세요', en: 'A linked device session is required — sign in from the Argo app' },
  e2ee_already_on_this: { status: 400, ko: '이미 이 기기에서 켜져 있습니다', en: 'Already enabled on this device' },
  e2ee_already_on_other: { status: 409, ko: '이미 다른 기기에서 켜져 있습니다 — 그 기기에서 이 기기를 승인해 주세요', en: 'Already enabled on another device — approve this device from that device' },
  e2ee_plan_required: { status: 403, ko: '종단간 암호화는 동기화가 도는 상태(Pro·체험)에서 켤 수 있습니다', en: 'End-to-end encryption can be turned on while sync is active (Pro or trial)' },
  e2ee_no_key_here: { status: 400, ko: '이 기기에 열쇠가 없습니다 — 열쇠 보유 기기에서 승인해 주세요', en: 'This device holds no key — approve from a device that has the key' },
  e2ee_approve_target_required: { status: 400, ko: '승인할 기기를 지정해 주세요', en: 'Specify a device to approve' },
  e2ee_approve_self: { status: 400, ko: '이 기기 자신은 승인 대상이 아닙니다 — 다른 기기에서 이 기기를 승인해 주세요', en: 'This device cannot approve itself — approve it from another device' }, // 위험 파일 검수 R-5(2026-09-23 신규)
  e2ee_target_pubkey_missing: { status: 404, ko: '대상 기기의 공개키가 없습니다(앱 업데이트·로그인 확인)', en: 'The target device has no public key (check for app updates and sign-in)' },
  e2ee_retry_later: { status: 429, ko: '잠시 후 다시 시도해 주세요', en: 'Please try again shortly' },
  e2ee_already_has_key: { status: 400, ko: '이미 이 기기에 열쇠가 있습니다', en: 'This device already has the key' },
  e2ee_no_recovery: { status: 404, ko: '복구 코드가 설정돼 있지 않습니다', en: 'No recovery code is set up' },
  e2ee_bad_recovery_code: { status: 400, ko: '복구 코드가 맞지 않습니다', en: 'The recovery code is incorrect' },
  e2ee_revoke_target_required: { status: 400, ko: '제거할 기기를 지정해 주세요', en: 'Specify a device to remove' },
  e2ee_revoke_self: { status: 400, ko: '이 기기 자신은 제거할 수 없습니다', en: 'This device cannot remove itself' },
  e2ee_unknown_action: { status: 400, ko: '알 수 없는 action', en: 'Unknown action' },
  // 회의실 게이트(#395) — 세 라우트(새 회의·전환·마치기)가 같은 코드로 응답. 문구는 #393 DELETE 핀(/진행 중|still speaking/)을 잇는다
  room_busy: { status: 409, ko: '발언이 진행 중입니다 — 끝난 뒤 다시 시도해 주세요.', en: 'An agent is still speaking — try again after it finishes.' },
  // 팀 메신저 크루 등록(app/api/companies/[ws]/msgr) — S2 검수 MEDIUM-5(하드코딩 문구·PG 원문 노출 제거)
  msgr_notify_bad_request: { status: 400, ko: '알림 설정 요청이 올바르지 않습니다 — 켜기/끄기 값만 받습니다', en: 'Bad notification setting request — only an on/off value is accepted' },
  msgr_bad_request: { status: 400, ko: '조직 id·에이전트·허용 범위(all|list|owner)를 확인해 주세요', en: 'Check the organization id, agent, and allow scope (all|list|owner)' },
  msgr_crew_not_found: { status: 404, ko: '에이전트가 없습니다', en: 'Agent not found' },
  msgr_pro_required: { status: 403, ko: '에이전트를 메신저에 연결하려면 Argo Pro가 필요합니다. Pro로 바꾸면 멈춘 에이전트가 바로 다시 연결됩니다.', en: 'Connecting agents to Messenger needs Argo Pro. Paused agents reconnect as soon as you upgrade to Pro.' },
  msgr_free_agent_limit: { status: 403, ko: '무료 계정은 메신저에 에이전트를 4명까지 연결할 수 있는데, 대신 멈출 에이전트가 없어 연결하지 못했습니다. Pro면 제한이 없습니다.', en: 'Free accounts can connect up to 4 agents to Messenger, and there was no agent to pause in its place. Pro has no limit.' },
  msgr_app_update_required: { status: 403, ko: '무료 계정의 에이전트는 최신 Argo 앱이 켜져 있을 때 메신저에 연결됩니다. Argo 앱을 업데이트하면 에이전트가 다시 연결됩니다.', en: 'On a free account, agents connect to Messenger while the latest Argo app is running. Update the Argo app and your agents reconnect.' },
  msgr_archive_signin: { status: 401, ko: '메신저 기록을 옮기려면 이 기기에서 Argo에 로그인해 주세요.', en: 'Sign in to Argo on this device to move your Messenger history.' },
  msgr_archive_owner: { status: 403, ko: '이 회사를 만든 계정으로 로그인해야 이 화면에서 메신저 기록을 옮길 수 있습니다.', en: 'Sign in with the account that created this company to move Messenger history from this screen.' },
  msgr_archive_not_paused: { status: 409, ko: '메신저 서비스가 아직 운영 중이라 기록을 옮기지 않습니다.', en: 'Messenger is still running, so history is not moved yet.' },
  msgr_upstream: { status: 502, ko: '조직 서버 응답 오류 — 잠시 후 다시 시도해 주세요', en: 'Organization server error — please try again shortly' },
  // 회사 정보 읽기 실패(F3, 2026-10-05) — 없음(404 company_not_found)과 갈라 화면이 '찾을 수 없음'으로 바뀌지 않게
  // 엔진 오류 코드(F11) — ko는 엔진이 던지던 문장 그대로
  crew_not_found: { status: 404, ko: '존재하지 않는 에이전트입니다', en: 'This agent does not exist' },
  team_not_found: { status: 404, ko: '해당 팀의 에이전트가 없습니다', en: 'No agents are in that team' },
  approval_not_found: { status: 404, ko: '존재하지 않는 결재입니다', en: 'This approval does not exist' },
  approval_already_resolved: { status: 409, ko: '이미 처리된 결재입니다', en: 'This approval was already handled' },
  approval_org_policy: { status: 403, ko: '조직 정책: 이 결재는 팀 메신저에서 조직 관리자(결재권자)만 확정할 수 있습니다', en: 'Organization policy: only an org admin (approver) can decide this, in the team messenger' },
  routine_not_found: { status: 404, ko: '루틴을 찾을 수 없습니다', en: 'Routine not found' },
  routine_fields_required: { status: 400, ko: '에이전트·제목·지시가 필요합니다', en: 'An agent, title and instruction are required' },
  routine_title_required: { status: 400, ko: '제목이 필요합니다', en: 'A title is required' },
  routine_prompt_required: { status: 400, ko: '지시가 필요합니다', en: 'An instruction is required' },
  routine_crew_required: { status: 400, ko: '에이전트가 필요합니다', en: 'An agent is required' },
  routine_once_date_required: { status: 400, ko: '1회 예약은 날짜(YYYY-MM-DD)가 필요합니다', en: 'A one-time schedule needs a date (YYYY-MM-DD)' },
  routine_time_format: { status: 400, ko: '예약 시각은 HH:MM 형식', en: 'Schedule times must be in HH:MM format' },
  routine_interval_range: { status: 400, ko: '반복 간격은 10~1440분', en: 'The repeat interval must be 10 to 1440 minutes' },
  routine_times_max: { status: 400, ko: '예약 시각은 하루 8개까지', en: 'At most 8 schedule times per day' },
  routine_dow_range: { status: 400, ko: '요일은 일(0)~토(6) 범위', en: 'The weekday must be Sunday (0) to Saturday (6)' },
  routine_verify_path_len: { status: 400, ko: '완료 조건 파일 경로는 200자 이내', en: 'A completion-check file path must be 200 characters or fewer' },
  routine_verify_path_relative: { status: 400, ko: '완료 조건 경로는 회사 기억 안 상대경로만', en: 'Completion-check paths must be relative paths inside the company memory' },
  routine_verify_path_traversal: { status: 400, ko: '완료 조건 경로에 상위 탈출(..) 금지', en: 'Completion-check paths cannot go up a folder (..)' },
  routine_verify_files_max: { status: 400, ko: '완료 조건 파일은 5개까지', en: 'At most 5 completion-check files' },
  // 그라운드 — 기억 트리·결정 확인(2026-12-09)
  ground_path_invalid: { status: 400, ko: '기억 폴더 밖이거나 쓸 수 없는 경로입니다', en: 'This path is outside the memory folder or cannot be used' },
  ground_dir_not_found: { status: 404, ko: '폴더를 찾을 수 없습니다', en: 'Folder not found' },
  ground_file_not_found: { status: 404, ko: '파일을 찾을 수 없습니다', en: 'File not found' },
  ground_tree_failed: { status: 500, ko: '기억 폴더를 읽지 못했습니다 — 잠시 후 다시 열어 주세요', en: 'Could not read the memory folder — please open it again shortly' },
  ground_bad_request: { status: 400, ko: '요청 형식이 올바르지 않습니다', en: 'The request is not in the right format' },
  ground_decision_not_found: { status: 404, ko: '결정을 찾을 수 없습니다', en: 'Decision not found' },
  ground_decision_state: { status: 409, ko: '지금 상태에서는 할 수 없는 동작입니다', en: 'This action is not possible in the current state' },
  ground_what_invalid: { status: 400, ko: '결정 문장은 1~300자여야 합니다', en: 'The decision text must be 1 to 300 characters' },
  ground_section_invalid: { status: 400, ko: '절은 취향·결정·금지 가운데 하나여야 합니다', en: 'The section must be one of preference, decision, or no-go' },
  ground_decisions_failed: { status: 500, ko: '결정 목록을 처리하지 못했습니다 — 잠시 후 다시 시도해 주세요', en: 'Could not process the decision list — please try again shortly' },
  ground_off: { status: 404, ko: '이 기능은 꺼져 있습니다', en: 'This feature is turned off' },
  todo_op_invalid: { status: 400, ko: '알 수 없는 동작입니다', en: 'Unknown action' },
  todo_bad_request: { status: 400, ko: '요청 형식이 올바르지 않습니다', en: 'The request is not in the right format' },
  todo_kind_invalid: { status: 400, ko: '종류는 할 일(todo) 또는 대기 작업(queue)이어야 합니다', en: 'The type must be a to-do (todo) or queued work (queue)' },
  todo_text_invalid: { status: 400, ko: '내용은 1~500자여야 합니다', en: 'The text must be 1 to 500 characters' },
  todo_due_invalid: { status: 400, ko: '기한은 실제 날짜(YYYY-MM-DD)여야 합니다', en: 'The due date must be a real date (YYYY-MM-DD)' },
  todo_agent_not_found: { status: 400, ko: '존재하지 않는 에이전트입니다', en: 'This agent does not exist' },
  todo_limit: { status: 400, ko: '할 일·대기 작업은 1000개까지 둘 수 있습니다 — 끝낸 항목을 지운 뒤 다시 추가해 주세요', en: 'You can keep up to 1000 to-dos and queued items — remove finished ones and try again' },
  todo_not_found: { status: 404, ko: '항목을 찾을 수 없습니다', en: 'Item not found' },
  todos_load_failed: { status: 500, ko: '할 일 목록을 읽지 못했습니다 — 잠시 후 다시 열어 주세요', en: 'Could not read the to-do list — please reopen it shortly' },
  todos_save_failed: { status: 500, ko: '할 일을 저장하지 못했습니다 — 잠시 후 다시 시도해 주세요', en: 'Could not save the to-do — please try again shortly' },
  crew_slug_reserved: { status: 400, ko: '에이전트 이름이 회의실 내부 이름(room-)과 겹칩니다 — 다른 이름으로 영입해 주세요', en: "That agent name collides with the meeting room's internal name (room-) — please hire with a different name" },
  company_name_required: { status: 400, ko: '이름이 필요합니다', en: 'A name is required' },
  company_budget_invalid: { status: 400, ko: '예산은 0 이상의 숫자', en: 'Budget must be a number of 0 or more' },
  company_lang_invalid: { status: 400, ko: '언어는 ko 또는 en이어야 합니다', en: 'Language must be ko or en' },
  company_default_model_invalid: { status: 400, ko: '기본 러너에서 쓸 수 없는 모델입니다 — 목록에서 다시 골라 주세요', en: 'That model is not available on the default runner — pick one from the list' },
  company_default_model_no_runner: { status: 400, ko: '기본 모델을 고르려면 먼저 기본 러너를 골라 주세요', en: 'Pick a default runner before choosing a default model' },
  vault_bad_request: { status: 400, ko: 'rel·content가 필요합니다', en: 'rel and content are required' },
  vault_note_only: { status: 400, ko: '주제 노트만 수정할 수 있습니다', en: 'Only topic notes can be edited' },
  vault_doc_not_found: { status: 404, ko: '문서를 찾을 수 없습니다', en: 'Document not found' },
  crew_card_not_found: { status: 404, ko: '에이전트를 찾을 수 없습니다', en: 'Agent not found' },
  crew_card_read_failed: { status: 500, ko: '에이전트 카드를 읽지 못했습니다', en: "Couldn't read the agent card" },
  mail_fields_required: { status: 400, ko: '수신 에이전트와 내용이 필요합니다', en: 'A recipient agent and a message are required' },
  vault_conflict: { status: 409, ko: '편집하는 동안 다른 곳에서 이 문서가 바뀌었습니다', en: 'This document changed elsewhere while you were editing' },
  archive_not_found: { status: 404, ko: '삭제한 회사를 찾을 수 없습니다', en: 'Deleted company not found' },
  archive_restore_exists: { status: 409, ko: '이미 목록에 같은 회사가 있어 되돌릴 수 없습니다 — 목록에서 그 회사를 열어 보세요', en: 'The same company is already in your list, so it cannot be restored — open it from the list' },
  archive_restore_failed: { status: 500, ko: '회사를 되돌리지 못했습니다 — 잠시 후 다시 시도해 주세요', en: 'Could not restore the company — please try again shortly' },
  // 보관함(app/api/companies/[ws]/trash, 2차 검수 M3) — 항목이 이미 사라졌거나(복구·삭제가 먼저 일어남) 입력이 없을 때 시스템 원문(경로) 대신 문구
  trash_item_gone: { status: 404, ko: '이미 복구했거나 지운 대화예요 — 목록을 다시 불러왔어요', en: 'That conversation was already restored or deleted — the list was refreshed' },
  trash_bad_request: { status: 400, ko: '어떤 대화인지 알 수 없어요', en: 'Could not tell which conversation' },
  trash_failed: { status: 500, ko: '보관함 작업을 마치지 못했습니다 — 잠시 뒤 다시 시도해 주세요', en: "Couldn't finish that — please try again shortly" },
  // 아티팩트(app/api/companies/[ws]/artifacts — src/artifact-list.mjs). 폴더·휴지통은 표지일 뿐 원본 파일은 그대로다
  artifact_folder_name_invalid: { status: 400, ko: '폴더 이름은 1~60자이고 / 와 \\ 를 쓸 수 없어요', en: 'Folder names are 1–60 characters and cannot contain / or \\' },
  artifact_folder_limit: { status: 409, ko: '폴더는 200개까지 만들 수 있어요', en: 'You can create up to 200 folders' },
  artifact_folder_unknown: { status: 404, ko: '그 폴더가 없어요 — 목록을 다시 불러와 주세요', en: 'That folder does not exist — reload the list' },
  artifact_patch_invalid: { status: 400, ko: '바꿀 파일(최대 500개)과 폴더 또는 휴지통 값을 보내 주세요', en: 'Send the files to change (up to 500) and a folder or trash value' },
  artifact_cursor_invalid: { status: 400, ko: '목록 위치 값이 올바르지 않아요 — 처음부터 다시 불러와 주세요', en: 'Invalid list position — reload from the start' },
  artifact_failed: { status: 500, ko: '아티팩트 작업을 마치지 못했습니다 — 잠시 뒤 다시 시도해 주세요', en: "Couldn't finish that — please try again shortly" },
  // 첨부 업로드(app/api/companies/[ws]/chat/upload — 한도는 app/lib/upload-limit.mjs 한 곳)
  upload_too_large: { status: 413, ko: '파일은 하나에 10MB까지 첨부할 수 있어요', en: 'Each file can be up to 10MB' },
  company_load_failed: { status: 500, ko: '회사 정보를 불러오지 못했습니다 — 잠시 후 다시 시도해 주세요', en: "Couldn't load the company — please try again shortly" },
  // 목표 하트비트(src/goal-heartbeat.mjs·/api/companies/[ws]/goals) — 루틴 편집 경로로 목표를 바꾸려 할 때와 목표 목록의 상태 바꾸기
  routine_is_goal: { status: 400, ko: '목표 하트비트는 루틴 화면의 목표 목록에서 바꿉니다', en: 'Goal heartbeats are changed in the Goals list on the Routines screen' },
  goal_not_found: { status: 404, ko: '목표 하트비트를 찾을 수 없습니다', en: 'Goal heartbeat not found' },
  goal_ended: { status: 409, ko: '이미 끝난 목표입니다', en: 'This goal has already ended' },
  goal_max_active: { status: 409, ko: '목표 하트비트는 동시에 5개까지 켤 수 있습니다', en: 'Up to 5 goal heartbeats can run at once' },
  goal_deadline_past: { status: 409, ko: '기한이 지난 목표는 다시 켤 수 없습니다', en: 'A goal past its deadline cannot be resumed' },
  goal_op_invalid: { status: 400, ko: '알 수 없는 동작입니다', en: 'Unknown action' },
  goal_run_now: { status: 400, ko: '목표 하트비트는 다음 확인 시각에 돕니다 — 바로 확인하려면 에이전트에게 말해 주세요', en: 'Goal heartbeats run at their next check time — to check now, ask the agent' },
  // 1:1 대화 인용(chat 라우트 quotes 검사)
  chat_quotes_invalid: { status: 400, ko: '인용 형식이 올바르지 않습니다 — 인용마다 비어 있지 않은 글(text)이 필요합니다', en: 'Invalid quotes — each quote needs non-empty text' },
  chat_quotes_too_many: { status: 400, ko: '인용은 한 번에 20개까지 보낼 수 있습니다', en: 'You can send up to 20 quotes at once' },
  chat_quote_too_long: { status: 400, ko: '인용은 4000자, 코멘트는 1000자까지입니다', en: 'A quote can be up to 4000 characters and a note up to 1000' },
  // 잠자기·데크 제안(B-4·B-2, 2026-12-08)
  sleep_invalid: { status: 400, ko: 'sleeping은 true 또는 false여야 합니다', en: 'sleeping must be true or false' },
  sleep_until_invalid: { status: 400, ko: '깨울 시각은 지금 이후 30일 안이어야 합니다', en: 'The wake time must be in the future and within 30 days' },
  suggestion_dismiss_invalid: { status: 400, ko: '숨길 제안 id가 올바르지 않습니다', en: 'Invalid suggestion id to dismiss' },
};

test('apiError — ko 문구는 기존 프로덕션 문자열 그대로 + 상태코드 + errorCode 동봉', async () => {
  assert.deepEqual(Object.keys(API_MSG).sort(), Object.keys(EXPECT).sort(), '사전 코드 집합 = 기대표(누락·잉여 즉시 노출)');
  for (const [code, exp] of Object.entries(EXPECT)) {
    const res = apiError(code, 'ko');
    assert.equal(res.status, exp.status, `${code} 상태코드`);
    const body = await res.json();
    assert.equal(body.error, exp.ko, `${code} ko 문구 회귀 0`);
    assert.equal(body.errorCode, code, `${code} errorCode 동봉`);
  }
});

test('apiError — en 문구 리터럴 고정, 미지원 언어값·미지정은 ko 폴백', async () => {
  for (const [code, exp] of Object.entries(EXPECT)) {
    const body = await apiError(code, 'en').json();
    assert.equal(body.error, exp.en, `${code} en 문구`);
    assert.ok(!/[가-힣]/.test(body.error), `${code} en에 한글 없음`);
    assert.equal(body.errorCode, code);
  }
  assert.equal((await apiError('e2ee_retry_later', 'de').json()).error, EXPECT.e2ee_retry_later.ko, '미지원 값 = ko');
  assert.equal((await apiError('e2ee_retry_later', undefined).json()).error, EXPECT.e2ee_retry_later.ko, '언어 미지정 = ko(기존 행동)');
});

test('apiError — 미등록 코드는 조용한 오문구 대신 throw(오타 fail-loud)', () => {
  assert.throws(() => apiError('no_such_code', 'ko'));
});

// ── ② recover 오입력 판별(행동) ──────────────────────────────────────────────
test('openDekWithKek — 코드 오입력은 E2EE_BAD_CODE 코드를 싣고, 옳은 코드는 여전히 열린다', async () => {
  const code = generateRecoveryCode();
  const salt = randomBytes(16).toString('base64');
  const kek = deriveRecoveryKek(code, salt);
  const dek = randomBytes(32);
  const wrap = wrapDekWithKek(kek, dek);
  assert.deepEqual(openDekWithKek(kek, wrap), dek, '인접 핀 — 옳은 코드 개봉은 그대로 동작');
  const wrongKek = deriveRecoveryKek(generateRecoveryCode(), salt); // 다른 코드 = 오입력
  try {
    openDekWithKek(wrongKek, wrap);
    assert.fail('오입력이 열리면 안 된다');
  } catch (e) {
    assert.equal(e.code, 'E2EE_BAD_CODE', '라우트가 문자열 매칭 없이 판별할 기계 코드');
    assert.equal(e.message, '복구 코드가 맞지 않습니다', 'ko 원문 유지(코드 없는 소비자 회귀 0)');
  }
});

// ── ③ e2ee 라우트 배선(소스 — 실호출 불가 자리의 보조 잠금) ──────────────────
test('배선 — e2ee 라우트: apiError 코드 실존·전 코드 사용·언어 인자 필수·쿠키 실판독·오입력 판별', async () => {
  const src = await readFile(new URL('../app/api/me/e2ee/route.js', import.meta.url), 'utf8');
  const used = new Set();
  // 호출부 전 형태 강제 — 인자 누락뿐 아니라 상수화(`, 'ko')`)도 그 갈래만 영구 한국어 고정이다
  // (분리 검수 MEDIUM-1 변이 실증: 상수화가 한 인자 금지 스캔을 그대로 통과했다. 호출부 단위
  // 게이트 교훈의 재적중 — 게이트는 함수가 아니라 호출부 형태로 잠근다).
  const calls = [...src.matchAll(/apiError\([^)]*\)/g)];
  assert.ok(calls.length > 0, 'apiError 호출이 하나도 없다 — 전환 자체가 풀린 것');
  for (const m of calls) {
    const shape = m[0].match(/^apiError\('([a-z0-9_]+)', lang\)$/);
    assert.ok(shape, `호출 형태 위반(코드 리터럴 + lang 변수만 허용): ${m[0]}`);
    assert.ok(shape[1] in API_MSG, `미등록 코드 '${shape[1]}' (오타 = 해당 갈래 500)`);
    used.add(shape[1]);
  }
  // e2ee_ 접두 코드만 이 라우트의 책임 — 다른 기능 라우트의 코드(room_busy 등)는 각자 테스트가 배선을 잠근다
  for (const code of Object.keys(API_MSG).filter((c) => c.startsWith('e2ee_'))) {
    assert.ok(used.has(code), `사전의 ${code}가 라우트에 배선되지 않음 — 그 갈래는 미번역 잔존`);
  }
  assert.match(src, /langFromCookieHeader\(req\.headers\.get\('cookie'\)\)/, 'argo-lang 쿠키를 읽지 않는다(상수화 변이)');
  assert.match(src, /e2\?\.code === 'E2EE_BAD_CODE'/, 'recover 오입력을 코드로 판별하지 않는다(문자열 매칭·원문 통과 변이)');
});

// ── ④ 이관 ko 문구의 사전 밖 재등장 금지 — auth-guard-lang 트립와이어와 같은 관례 ──
test('배선 — 이관 e2ee ko 문구가 error: 리터럴로 재등장하면 red', async () => {
  const appDir = fileURLToPath(new URL('../app/', import.meta.url));
  const entries = await readdir(appDir, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile() && /\.(mjs|js|jsx)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name));
  // 프리픽스 앵커(error: 직후 시작) — apimsg.mjs의 ko: 정의부와 타 문구의 부분 포함(예: feedback의
  // '저장에 실패했습니다. 잠시 후…')은 걸리지 않는다.
  const banned = new RegExp(`error:\\s*['"\`](${[
    '기기 연동 세션이 필요합니다', '이미 이 기기에서 켜져 있습니다', '이미 다른 기기에서 켜져 있습니다',
    '종단간 암호화는 동기화가 도는', '이 기기에 열쇠가 없습니다', '승인할 기기를 지정해',
    '대상 기기의 공개키가 없습니다', '잠시 후 다시 시도해 주세요', '이미 이 기기에 열쇠가 있습니다',
    '복구 코드가 설정돼 있지 않습니다', '복구 코드가 맞지 않습니다', '제거할 기기를 지정해',
    '이 기기 자신은 제거할 수 없습니다', '알 수 없는 action',
  ].join('|')})`);
  for (const f of files) {
    const m = (await readFile(f, 'utf8')).match(banned);
    assert.equal(m, null, `${f}: e2ee 문구 하드코딩 재등장 — apiError로 합류할 것: ${m?.[0] ?? ''}`);
  }
});

// ── ⑤ companies GET 실호출 — 프리셋 표시 언어 (리졸브 훅 = connector-catalog ⑧ 관례) ──
const { register } = await import('node:module');
register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url));
const companiesRoute = await import('../app/api/companies/route.js');
const getPresets = async (qs = '', headers = {}) => {
  const res = await companiesRoute.GET(new Request(`http://127.0.0.1/api/companies${qs}`, { headers }));
  assert.equal(res.status, 200);
  return (await res.json()).presets;
};
const hasKo = (ps) => ps.some((p) => /[가-힣]/.test(p.label + p.desc));

test('companies GET — 프리셋 표시 언어: ?lang 1순위, 부재 시 argo-lang 쿠키 폴백, 무단서는 ko', async () => {
  const bare = await getPresets();
  assert.ok(bare.length >= 3, '프리셋이 내려온다');
  assert.equal(bare[0].label, '크리에이터', '무단서 = ko(기존 행동 바이트 핀)');
  const cookieEn = await getPresets('', { cookie: 'argo-lang=en' });
  assert.ok(!hasKo(cookieEn), `en 쿠키 = 영어 프리셋(검수 실측 표면): ${JSON.stringify(cookieEn)}`);
  assert.equal(cookieEn[0].label, 'Creator');
  assert.ok(!hasKo(await getPresets('?lang=en')), '?lang=en = 영어(기존 행동 유지)');
  assert.ok(hasKo(await getPresets('?lang=ko', { cookie: 'argo-lang=en' })), '?lang=ko가 쿠키 en보다 우선(화면 UI 언어 1순위)');
  assert.ok(hasKo(await getPresets('?lang=de', { cookie: 'argo-lang=ko' })), '무효 ?lang은 버리고 쿠키(ko)로');
});

// F11(2026-10-05): 엔진·라우트 오류가 한국어 고정이라 영어 화면에도 한국어가 나왔다 — 코드로 화면 언어 문구를 고른다.
test('F11: 엔진이 던지는 오류에 errorCode가 붙고(문장은 그대로), 라우트는 그 코드로 표시 언어 문구를 내린다', async () => {
  const { apiErrorFrom, errorTextFor } = await import('../app/apimsg.mjs');
  const { createCompany } = await import('../src/workspace.mjs');
  const { resolveApproval, addApproval } = await import('../src/approvals.mjs');
  const { updateRoutine } = await import('../src/routines.mjs');
  const { removeAgentCard } = await import('../src/persona.mjs');
  await createCompany('co-f11', 'F11 회사', 'captain');
  const caught = async (p) => { try { await p; } catch (e) { return e; } return null; };
  const e1 = await caught(resolveApproval('co-f11', 'nope', true));
  assert.equal(e1.errorCode, 'approval_not_found'); assert.equal(e1.message, '존재하지 않는 결재입니다', '문장은 그대로(기존 소비자 회귀 0)');
  const a = await addApproval('co-f11', { slug: 'p', action: 'x' });
  await resolveApproval('co-f11', a.id, true);
  assert.equal((await caught(resolveApproval('co-f11', a.id, true))).errorCode, 'approval_already_resolved');
  assert.equal((await caught(updateRoutine('co-f11', 'nope', { enabled: true }))).errorCode, 'routine_not_found');
  assert.equal((await caught(updateRoutine('co-f11', 'nope', { title: ' ' }))).errorCode, 'routine_title_required');
  assert.equal((await caught(removeAgentCard('co-f11', 'ghost'))).errorCode, 'crew_not_found');
  const en = await apiErrorFrom(e1, 'en').json();
  assert.deepEqual(en, { error: 'This approval does not exist', errorCode: 'approval_not_found' });
  const plain = apiErrorFrom(new Error('원문 그대로'), 'en', 500);
  assert.equal(plain.status, 500); assert.equal((await plain.json()).error, '원문 그대로', '코드 없는 오류는 종전처럼');
  // 화면: 서버가 한국어로 그렸어도 errorCode가 있으면 화면 언어 문구
  assert.equal(errorTextFor({ error: '존재하지 않는 결재입니다', errorCode: 'approval_not_found' }, 404, 'en'), 'This approval does not exist');
  assert.equal(errorTextFor({ error: 'Company not found', errorCode: 'company_not_found' }, 404, 'ko', { company_not_found: { ko: '회사를 찾을 수 없습니다', en: 'Company not found' } }), '회사를 찾을 수 없습니다', '가드 사전도 쓴다');
  assert.equal(errorTextFor({ error: '원문' }, 400, 'en'), '원문');
  assert.equal(errorTextFor({}, 502, 'en'), 'Request failed (502)');
  assert.equal(errorTextFor({}, 502, 'ko'), '요청 실패 (502)');
});

// 용어 변경 T1(2026-10-05): 한국어만 있던 라우트 문구 3곳을 사전 코드로 옮겼다 — 화면은 errorCode로 화면 언어 문구를 고르고,
// 카드 읽기 500은 사유를 지우지 않도록 errorCode 없이 표시 언어 문구 + 실제 사유를 내린다.
test('T1: 쪽지·위임 스위치·카드 읽기 실패 문구 — 사전 코드로 내리고(ko 기본), 화면은 en으로 다시 그린다', async () => {
  const { errorTextFor } = await import('../app/apimsg.mjs');
  const { createCompany, paths } = await import('../src/workspace.mjs');
  const { mkdir } = await import('node:fs/promises');
  await createCompany('co-t1', 'T1 회사', 'captain');
  const params = Promise.resolve({ ws: 'co-t1' });
  const req = (body) => new Request('http://localhost/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const mail = await import('../app/api/companies/[ws]/mail/route.js');
  const r1 = await mail.POST(req({ to: '', message: '' }), { params });
  assert.equal(r1.status, 400);
  const b1 = await r1.json();
  assert.deepEqual(b1, { error: '수신 에이전트와 내용이 필요합니다', errorCode: 'mail_fields_required' }, '요청 스코프 밖(쿠키 없음) = ko');
  assert.equal(errorTextFor(b1, 400, 'en'), 'A recipient agent and a message are required');

  const deleg = await import('../app/api/companies/[ws]/chat/delegation/route.js');
  const r2 = await deleg.POST(req({ slug: 'ghost', limit: true }), { params });
  assert.equal(r2.status, 404);
  const b2 = await r2.json();
  assert.deepEqual(b2, { error: '에이전트를 찾을 수 없습니다', errorCode: 'crew_card_not_found' });
  assert.equal(errorTextFor(b2, 404, 'en'), 'Agent not found');

  // 카드 파일 자리에 폴더 — 읽기는 실패하지만 없음(NOT_FOUND)이 아니다 → 500 + 실제 사유
  await mkdir(join(paths('co-t1').agents, 'broken.md'), { recursive: true });
  const card = await import('../app/api/companies/[ws]/agents/[slug]/route.js');
  const r3 = await card.GET(new Request('http://localhost/x'), { params: Promise.resolve({ ws: 'co-t1', slug: 'broken' }) });
  assert.equal(r3.status, 500);
  const b3 = await r3.json();
  assert.match(b3.error, /^에이전트 카드를 읽지 못했습니다: \S/, '사유를 붙인다');
  assert.equal(b3.errorCode, undefined, 'errorCode를 실으면 화면이 사유를 버린다');
});
