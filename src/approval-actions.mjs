// 결재 처리의 공통 동작 — 웹 결재함·대화창 카드·메신저 버튼이 같은 경로를 탄다.
import { resolveApproval } from './approvals.mjs';
import { chat } from './chat.mjs';
import { loadThread, appendTurn, turnScope, scopeKey, scopedSession } from './thread.mjs';
import { approvalMsg } from './inbound-marks.mjs'; // 후속 턴 머리말 = 1:1 화면이 결재 결과 카드로 판정하는 표지(이 기록만 via가 없다)
import { loadCompany } from './workspace.mjs'; // 회사 주인 id — 메신저 결재를 확정한 사람이 주인인지(후속 줄 머리말·actor)
import { emitNotify } from './notify.mjs'; // 후속 턴 결과를 원 채널(메신저)로 — 카드 약속('이어서 보고합니다') 이행

/** 상태 변경 + 후속 처리. kind:'tool'은 대기 중인 턴이 스스로 재개하므로 후속 턴이 없다.
    kind:'profile'/'hire'/'setting'/'routine'/'goal'은 승인 시 서버가 payload를 실행(카드 수정·영입·허용 목록 설정 변경·예약 끄기/켜기/지우기)한 뒤 — 후속 턴이 결과를
    사용자에게 보고한다.
    kind:'capability'는 없어졌다(2026-07-30) — 능력이 설치 시점부터 전권이라 켤 것이 없다
    (capabilities.mjs). 옛 결재함에 남은 capability 항목은 여기서 특별 처리 없이 그냥 해소된다. */
export async function resolveWithFollowUp(wsId, id, approve, opts = {}) {
  const item = await resolveApproval(wsId, id, approve, opts);
  if (item.kind === 'loop') {
    // 루프 막힘(LOOP: blocked) 결재 — 승인이면 루틴을 다시 켠다(다음 틱에 재개), 거절이면 정지 유지.
    // 후속 턴을 돌리지 않는다: 재개된 루프의 다음 회차가 곧 후속이고, 여기서 턴을 더 쓰면 비용 이중.
    if (approve && item.payload?.routineId) {
      const { resumeLoop } = await import('./routines.mjs');
      await resumeLoop(wsId, item.payload.routineId).catch((e) => console.error('[argo] 루프 재개 실패:', e.message));
    }
    return item;
  }
  if (item.kind !== 'tool') {
    followUp(wsId, item, approve).catch((e) => console.error('[argo] 결재 후속 턴 실패:', e.message));
  }
  return item;
}

/** profile/hire 승인 — payload를 서버가 직접 적용. 성공 요약 문자열을 돌려준다(후속 턴 메시지 재료). */
async function applyPayload(wsId, item, { session } = {}) {
  const p = item.payload ?? {};
  if (item.kind === 'profile') {
    const { updateAgentMeta, appendAgentRule, setAgentRules, setAgentSection } = await import('./persona.mjs');
    const changes = p.changes ?? {};
    let after = null;
    if (Object.keys(changes).length) after = await updateAgentMeta(wsId, p.slug, changes);
    if (Array.isArray(p.rules)) after = await setAgentRules(wsId, p.slug, p.rules); // 규칙 전체 교체가 먼저, 그 위에 한 줄 추가
    if (p.rule) after = await appendAgentRule(wsId, p.slug, p.rule);
    if (typeof p.section === 'string' && p.section.trim()) after = await setAgentSection(wsId, p.slug, p.section, p.body ?? '');
    return `적용 완료 — ${after?.name ?? p.slug}의 프로필이 변경되었다.`;
  }
  if (item.kind === 'mcp') {
    // 크루 주도 도구 설치 — 카탈로그(검증된 목록) 또는 호스트 가져오기(이 컴퓨터의 Claude Code
    // 등록분)만 허용. 임의 command 지정은 크루에게 열지 않는다(프롬프트 인젝션 방어).
    // 신규 생성 경로는 전권 전환으로 소멸(chat.mjs가 즉시 설치) — 과거 버전이 쌓아둔 대기 항목 완결용 유지.
    const { installMcp, importHostMcp } = await import('./market.mjs');
    const src = p.source;
    const id = String(p.id ?? '');
    const r = src === 'host' ? await importHostMcp(wsId, id) : await installMcp(wsId, id);
    return `설치 완료 — 도구 "${r?.name ?? id}"가 이 회사에 연결되었다. 다음 턴부터 사용할 수 있다.`;
  }
  if (item.kind === 'connector') {
    // 커넥터 쓰기 — **서버가 실행한다**. 크루에게 "이제 실행하라"고 돌려주면 같은 게이트를 다시 만나
    // 결재가 무한히 쌓인다(게이트는 러너 무관 단일 지점이라 우회가 없다). approved 플래그로 한 번만 통과.
    const { callConnectorTool } = await import('./connectors.mjs');
    const { serverId, tool, args, lang } = p;
    // 카드에 뜬 것과 실제로 실행되는 것이 같아야 한다. action 문자열과 payload는 등록 시점에만
    // 맞춰지고 그 뒤 검증이 없었다 — CLI 러너(codex·gemini·antigravity)는 도구 게이트를 지나지 않아
    // 결재 파일을 직접 고칠 수 있으므로, 사장이 `create_event`를 보고 승인했는데 `delete_event`가
    // 실행될 수 있었다(분리 검수 지적 2026-08-01). 어긋나면 실행하지 않는다.
    if (item.action !== `${serverId} · ${tool}`) {
      return `실행 취소 — 결재 내용(${item.action})과 실행 대상(${serverId} · ${tool})이 다르다. 사용자에게 다시 올려라.`;
    }
    // 2026-09-27 N5(유건 결정) — 메신저 결재는 실행 직전 조직 자격을 다시 본다. 메신저와 무관한 결재(item.msgr 없음)는 그대로 실행.
    if (item.msgr?.orgId) {
      const { msgrOrgEntitledForApproval } = await import('./gateway/msgr.mjs');
      if (!(await msgrOrgEntitledForApproval(item.msgr.orgId, { session }))) {
        return '무료 기간이 끝나 실행하지 않았습니다. 조직 관리자에게 문의하세요.';
      }
    }
    const r = await callConnectorTool(wsId, serverId, tool, args ?? {}, { lang: lang ?? 'ko', approved: true });
    if (!r.ok) {
      const detail = r.content?.[0]?.text ?? r.error ?? '';
      return `실행 실패 — ${detail}`.slice(0, 300);
    }
    const text = (r.content ?? []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n').slice(0, 600);
    return `실행 완료 — ${serverId}/${tool}${text ? `\n${text}` : ''}`;
  }
  if (item.kind === 'setting') {
    // 에이전트가 올린 설정 변경(argo_settings — 주인의 1:1 직접 지시가 아닌 턴) — 서버가 허용 목록 키만 적용한다.
    // 카드에 보인 문구와 실제로 바뀌는 것이 같아야 한다(커넥터 결재와 같은 대조 — CLI 러너는 결재 파일을 직접 고칠 수 있다). 어긋나면 적용하지 않는다.
    const { applyApprovedSetting, settingActionText } = await import('./argo-self.mjs');
    if (item.action !== settingActionText(p, p.lang)) return `적용 취소 — 결재 내용(${item.action})과 바꿀 값이 다르다. 사용자에게 다시 올려라.`;
    return applyApprovedSetting(wsId, p, { slug: p.by ?? item.slug }); // 꺼질 다른 회사 비서를 다시 대조 — 이전 값은 싣지 않는다(후속 보고는 결재를 올린 방으로 간다)
  }
  if (item.kind === 'routine') {
    // 에이전트가 올린 예약 끄기·켜기·지우기(cancel_routine — 주인의 1:1 직접 지시가 아닌 턴). 카드 문구와 실제로 바뀌는 예약·동작이 같아야 한다(설정 결재와 같은 대조).
    const { applyApprovedRoutineChange, routineChangeText } = await import('./argo-self.mjs');
    if (item.action !== routineChangeText(p, p.lang)) return `적용 취소 — 결재 내용(${item.action})과 바꿀 예약이 다르다. 사용자에게 다시 올려라.`;
    return applyApprovedRoutineChange(wsId, p);
  }
  if (item.kind === 'goal') {
    // 에이전트가 올린 목표 하트비트 만들기·멈춤·다시 켜기·끄기(goal_heartbeat — 주인의 1:1 직접 지시가 아닌 턴). 카드 문구와 실제로 일어나는 일이 같아야 한다(설정·예약 결재와 같은 대조).
    const { applyApprovedGoal, goalActionText, goalReasonText } = await import('./goal-heartbeat.mjs');
    if (item.action !== goalActionText(p, p.lang) || (p.op === 'start' && item.reason !== goalReasonText(p, p.lang))) return `적용 취소 — 결재 내용(${item.action})과 실제 내용이 다르다. 사용자에게 다시 올려라.`;
    return applyApprovedGoal(wsId, p);
  }
  if (item.kind === 'hire') {
    const { createAgentFromPrompt, updateAgentMeta } = await import('./persona.mjs');
    const agent = await createAgentFromPrompt(wsId, p.brief, { name: p.name, team: p.team });
    if (p.runner || p.model) {
      await updateAgentMeta(wsId, agent.slug, { ...(p.runner ? { runner: p.runner } : {}), ...(p.model ? { model: p.model } : {}) });
    }
    // 영입 시운전 — 새 크루가 스스로 첫 인사+샘플 산출물을 만든다(영입 API와 동일 경로)
    import('./trial.mjs').then((m) => m.runTrialTurn(wsId, agent.slug)).catch(() => {});
    return `영입 완료 — ${agent.name}(${agent.slug})이(가) 합류했고 첫 시운전을 시작했다.`;
  }
  return '';
}

async function followUp(wsId, item, approve, { runChat = chat, session } = {}) {
  // 메신저에서 확정한 사람(resolvedBy — syncApprovals가 msgr 결재 행의 decided_by로 남긴다). 주인이 아니면(조직 관리자 — 고위험 기본 정책) 후속 줄의
  // 머리말을 '(관리자 결재)'로, 확정한 사람을 actor로 남긴다 — 스레드 맥락·요약이 관리자 결정을 사용자 결정(captain)으로 적지 않게(5차 검수 LOW-3).
  // 메신저 밖 창구(웹·텔레그램·슬랙)는 주인만 확정하므로 종전대로. 주인 id를 모르면 주인이 아닌 것으로 본다(threadCtxLine과 같은 기준)
  const byUid = item.resolvedBy?.via === 'msgr' && item.resolvedBy.uid ? String(item.resolvedBy.uid) : null;
  const ownerId = byUid ? (await loadCompany(wsId).catch(() => ({}))).ownerId ?? null : null;
  const by = byUid && byUid !== ownerId ? 'admin' : 'owner';
  const actor = byUid ? { actor: { uid: byUid, relay: false } } : {};
  let msg;
  if ((item.kind === 'profile' || item.kind === 'hire' || item.kind === 'mcp' || item.kind === 'connector' || item.kind === 'setting' || item.kind === 'routine' || item.kind === 'goal') && approve) {
    // 서버가 payload를 먼저 적용하고, 결과를 크루가 사용자에게 보고한다(크루 재실행 금지 — 이중 적용 방지)
    let outcome;
    try {
      outcome = await applyPayload(wsId, item, { session });
    } catch (e) {
      outcome = `적용 실패: ${String(e.message || e).slice(0, 160)}`;
    }
    msg = approvalMsg(by, `"${item.action}" 이(가) 승인되었고 시스템이 처리했다 — ${outcome}`, 'applied');
  } else if (item.kind === 'org_doc') {
    // G-4: 서버(msgr_apply_org_doc)가 승인자의 권한으로 이미 반영했다 — 크루는 다시 쓰지 않는다
    msg = approve
      ? approvalMsg('admin', `조직 문서 제안 "${item.action}" 이(가) 승인되어 서버가 문서에 반영했다.`, 'docApplied')
      : approvalMsg('admin', `조직 문서 제안 "${item.action}" 이(가) 거절되었다. 반영되지 않았다`, 'docRejected');
  } else {
    msg = item.kind === 'capability'
      ? (approve
        ? approvalMsg(by, `"${item.action}" 이(가) 승인되어 능력이 켜졌다.`, 'capOn')
        : approvalMsg(by, `"${item.action}" 이(가) 거절되었다.`, 'capOff'))
      : approve
      ? approvalMsg(by, `요청한 "${item.action}" 이(가) 승인되었다.`, 'approved')
      : approvalMsg(by, `요청한 "${item.action}" 이(가) 거절되었다.`, 'rejected');
  }
  const t = await loadThread(wsId, item.slug);
  // 텔레그램 결재의 후속 답은 카드가 실린 방(item.tg.chatId)으로 나간다(gateway approval_followup). 그 방이 그룹이면 그 그룹 범위 세션을 잇는다 —
  // 전역 세션(주인의 데스크톱·1:1 대화)을 이으면 주인 대화가 그룹 답에 섞인다. ponytail: 그룹 판정은 채팅 id 부호(Bot API: 그룹·슈퍼그룹 음수, 1:1 양수) — 카드에 방 종류를 저장하지 않아서
  const tgGroup = item.tg?.chatId && Number(item.tg.chatId) < 0 ? { chatId: item.tg.chatId, chatType: 'group' } : null;
  // 카드 방이 그룹이 아니면 결재를 올린 턴의 범위(item.scope — 슬랙 채널·텔레그램 그룹·자동 턴 목적지)로 — 채널 내용이 주인의 전역 대화로 섞이지 않게(검수 LOW)
  const followCtx = tgGroup ?? (item.scope ? { kind: 'scope', scope: item.scope } : null);
  const tgScope = turnScope(followCtx);
  try {
    // 메신저발 결재의 후속 턴은 메신저 턴으로 — 파일 규약(messengerNote)을 받아야 '경로를 적으면
    // 첨부된다'가 작동한다(검수 M-1: 이게 없으면 승인 후속이 규약을 못 받는 유일한 턴이었다).
    const r = item.msgr
      ? await (await import('./gateway/msgr.mjs')).runMessengerContinuation(wsId, item.slug, item.msgr, msg, t.sessionId, { runChat, session, ownerApproved: approve === true, ...(item.from ? { notOwnerDirect: item.from } : {}),
        // 이어 실행 근거 — 이 후속 턴이 올리는 결재 카드는 원래 글(실행 완료)에 붙는다. 승인된 부모 결재 행(rowId)이 있으면 followup_of로 싣는다(봇 선례, 옛 서버 가드도 받는다)
        continuation: { kind: 'followup', ...(approve === true && item.msgr.rowId ? { followupOf: item.msgr.rowId } : {}) } })
      : await runChat(wsId, item.slug, msg, tgScope ? scopedSession(t, scopeKey(tgScope)).sessionId : t.sessionId, { ...(item.tg?.chatId ? { source: 'messenger' } : {}), ...(followCtx ? { mirrorCtx: followCtx } : {}), ...(item.scope?.kind === 'link' && item.scope.memoryOff === true ? { journal: { off: true } } : {}) /* 메신저 v2 기억 안 남김 방의 결재 후속 — 일지 없음 */, ...(item.from ? { notOwnerDirect: item.from } : {}) /* 사장 직접 턴이 아닌 턴(위임·쪽지·세션 메시지)에서 올린 결재의 후속 — 풀 오토만 끈다(출처·프롬프트는 그대로, LOW-5). 이 턴에서 다시 올린 결재도 같은 표지 */ });
    await appendTurn(wsId, item.slug, { userMsg: msg, reply: r.reply, handover: r.handover, sessionId: r.sessionId, artifacts: r.artifacts, contextScope: r.contextScope, runMeta: r.runMeta, ...actor });
    // 결재가 메신저에서 왔으면(item.tg) 후속 보고도 그 방으로 — 이 방송이 없어서 카드가
    // "이어서 보고합니다"라고 약속하고 영원히 무소식이었다(실사용 제보 2026-07-30). 파일 첨부는
    // sendTgReply의 경로 규약이 그대로 작동하므로 "승인 = 실제 발송"이 여기서 성립한다.
    emitNotify({ type: 'approval_followup', wsId, item, reply: r.reply, ...(r.msgr ? { msgr: r.msgr, msgrReply: r.msgrReply } : {}) });
    return r;
  } catch (e) {
    // 크루의 자연어 보고 턴이 실패해도(예산 초과·크루 삭제·모델 장애) 사용자는 결과를 알아야 한다.
    // profile/hire는 부작용이 이미 적용됐으므로, 최소한 처리 결과를 스레드에 남긴다(무통보 방지).
    const note = (item.kind === 'profile' || item.kind === 'hire' || item.kind === 'setting' || item.kind === 'routine' || item.kind === 'goal') && approve
      ? `${msg}\n\n(자동 보고 실패 — 하지만 위 처리는 완료되었습니다: ${String(e.message || e).slice(0, 120)})`
      : `${msg}\n\n(후속 실행 실패: ${String(e.message || e).slice(0, 160)})`;
    // A failed reauthorization may not return channel kind. Keep any Messenger failure audit scoped.
    await appendTurn(wsId, item.slug, { userMsg: msg, reply: note, handover: null, sessionId: item.msgr || tgScope ? null : t.sessionId, ...actor, ...(item.msgr ? { contextScope: { kind: 'msgr', channelId: item.msgr.channelId, threadRoot: item.msgr.threadRoot } } : tgScope ? { contextScope: tgScope } : {}) }).catch(() => {});
    emitNotify({ type: 'approval_followup', wsId, item, reply: note }); // 실패도 무소식보다 통보가 낫다
    throw e;
  }
}
export const _followUpForTest = followUp;
