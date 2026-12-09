import { readAgentCard, saveAgentCard, removeAgentCard, updateAgentMeta, setAgentRules, setAgentSection } from '../../../../../../src/persona.mjs';
import { guardCompany, requestLang, csrfDenied } from '../../../../../auth.mjs';
import { API_MSG, apiError, apiErrorFrom } from '../../../../../apimsg.mjs';
import { normalizeAgentPermission } from '../../../../../../src/permission-level.mjs'; // 에이전트별 권한('' = 회사 풀 오토 따름 · 'ask' · 'full')

/** 카드 열람 — 카드가 곧 시스템 프롬프트(투명성) + 최근 업무·적용 스킬(크루 프로필). */
export async function GET(_req, { params }) {
  try {
    const { ws, slug } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { md, meta } = await readAgentCard(ws, slug);
    const [{ readEvents, recentTurnsOf }, { listInstalledSkills, loadMcp }, { agentStats }] = await Promise.all([
      import('../../../../../../src/events.mjs'),
      import('../../../../../../src/market.mjs'),
      import('../../../../../../src/billing.mjs'), // agentStats — 금액 집계는 billing 게이트로만
    ]);
    const events = await readEvents(ws, 300).catch(() => []);
    // 최신 8개 판정은 코어(recentTurnsOf) — 이전의 인라인 음수 슬라이스+역순은 최신순 배열에서
    // "가장 오래된 8개"를 집었다(검수 PR #209 실측: 12턴 시드에서 업무1~5 표시). 여긴 표시용 매핑만.
    const recent = recentTurnsOf(events, slug, 8)
      .map((e) => ({ gist: e.gist, ts: e.ts, ok: e.ok !== false, ms: e.ms ?? null }));
    const skills = await listInstalledSkills(ws).catch(() => []);
    const mcp = Object.keys((await loadMcp(ws).catch(() => ({ servers: {} }))).servers ?? {}); // 설치 MCP 이름 — 크루별 범위 편집 UI용
    const stats = await agentStats(ws, slug).catch(() => null);
    return Response.json({ md, meta, permission: normalizeAgentPermission(meta.permission), recent, skills, mcp, stats }); // permission = 정규화 값(카드 손편집 오타는 '')
  } catch (e) {
    // 원인을 가려서 돌려준다. 예전엔 catch가 통째로 삼켜서, 카드는 멀쩡한데 이벤트·스킬 읽기가
    // 실패해도 화면엔 "크루를 찾을 수 없습니다"가 떴다 — 사용자도 우리도 진짜 원인을 못 봤다
    // (실사용 신고 2026-08-02의 진단이 늦어진 이유). 없음은 404, 그 외는 500 + 실제 사유.
    if (e?.code === 'NOT_FOUND') return apiError('crew_card_not_found', await requestLang()); // 화면 언어 문구 + errorCode(F11)
    if (e?.code === 'BAD_SLUG') return Response.json({ error: String(e.message) }, { status: 400 }); // 경로 이탈 등 — 서버 잘못이 아니다
    const m = API_MSG.crew_card_read_failed; // 화면 언어 문구 + 실제 사유(errorCode를 싣지 않는다 — 실으면 화면이 사유를 버리고 사전 문구만 보인다)
    return Response.json({ error: `${(await requestLang()) === 'en' ? m.en : m.ko}: ${String(e?.message || e)}` }, { status: m.status });
  }
}

export async function PUT(req, { params }) {
  // 카드 통째 저장은 permission:(결재 없이 실행하는 권한)까지 바꿀 수 있다 — 회사 풀 오토 스위치(PUT /api/companies/[ws])와 같은 csrf 검사를 먼저 건다
  const csrf = csrfDenied(req); if (csrf) return csrf;
  try {
    const { ws, slug } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { md } = await req.json();
    if (!md?.trim()) return Response.json({ error: '카드 내용이 필요합니다' }, { status: 400 });
    const agent = await saveAgentCard(ws, slug, md);
    return Response.json({ agent });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 400); // 코드 달린 엔진 오류(없는 크루 등)는 화면 언어 문구(F11), 그 밖은 종전 원문
  }
}

/** 신원·범위 수정 — 이름·역할·팀·모델·러너·권한(permission) + 능력 범위(skills/mcp — 빈 값=전체, 'none'=없음, csv=지정만).
    카드 본문 편집(유건 지시 2026-09-07 "자유도"): rules(배열 = "일하는 방식" 통째 교체) · section+body(한 섹션 교체, 빈 body = 삭제). */
export async function PATCH(req, { params }) {
  const csrf = csrfDenied(req); if (csrf) return csrf; // permission:'full'은 회사 풀 오토와 같은 무게의 권한이다 — 회사 설정 PUT과 같은 순서(csrf → guardCompany)
  try {
    const { ws, slug } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { name, role, team, model, runner, effort, skills, mcp, permission, orb, archived, rules, section, body } = await req.json();
    if (Array.isArray(rules)) { const meta = await setAgentRules(ws, slug, rules); return Response.json({ meta }); }
    if (section !== undefined) { const meta = await setAgentSection(ws, slug, section, body); return Response.json({ meta }); }
    // permission — 'ask'·'full'·''(회사 설정 따름). 그 밖의 값은 저장하지 않는다(응답 permission이 실제 저장값). 다음 턴부터 적용된다(턴 시작에 카드를 읽는다)
    const meta = await updateAgentMeta(ws, slug, { name, role, team, model, runner, effort, skills, mcp, permission, orb, archived });
    return Response.json({ meta, permission: normalizeAgentPermission(meta.permission) });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 400); // 코드 달린 엔진 오류(없는 크루 등)는 화면 언어 문구(F11), 그 밖은 종전 원문
  }
}

/** 해고 — .archive/로 이동(복구 가능). */
export async function DELETE(_req, { params }) {
  try {
    const { ws, slug } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    await removeAgentCard(ws, slug);
    // 메신저의 파견 행도 바로 분리한다(검수 #fix-cross M3a) — 15초 미러는 이 프로세스가 본 카드 변화로만 해고를 알아서, 해고 직후 재시작하거나 미러가 아직 안 돈 틈에는 놓친다.
    // 응답을 기다리게 하지 않고(네트워크 지연이 해고를 늦추지 않게), 로그인이 없거나 오프라인이면 조용히 건너뛴다 — 그때는 다음 미러 틱이 처리한다.
    void import('../../../../../../src/gateway/msgr.mjs').then((m) => m.detachFiredCrew(ws, slug)).catch(() => {});
    return Response.json({ ok: true });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 400); // 코드 달린 엔진 오류(없는 크루 등)는 화면 언어 문구(F11), 그 밖은 종전 원문
  }
}
