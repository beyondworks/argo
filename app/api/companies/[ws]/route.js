import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { loadCompany, updateCompany, archiveCompany, paths } from '../../../../src/workspace.mjs';
import { scanAgents, listDocs } from '../../../../src/hub.mjs';
import { linkStats } from '../../../c/[ws]/graph2d-core.mjs'; // 연결 지표는 기억 그래프와 같은 셈법
import { docStats } from '../../../../src/deck-metrics.mjs'; // 데크 지표 — 화면·에이전트 상태 도구(argo_status)와 같은 함수
import { readDelegations } from '../../../../src/usage.mjs';
import { readUsageSummary } from '../../../../src/billing.mjs'; // 금액 집계는 billing 게이트로만
import { readRunnerLimits } from '../../../../src/runner-limits.mjs'; // 구독 잔여 한도(K91 — 금액 표시 대신) · 크루 대화창 입력줄 게이지(K92)
import { ensureScheduler } from '../../../../src/scheduler.mjs';
import { ensureGateway } from '../../../../src/gateway.mjs';
import { nudgeSync } from '../../../../src/sync.mjs';
import { guardCompany, authError, requestLang, csrfDenied } from '../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../apimsg.mjs';
import { loadRemoteCatalog, validateCompanyDefaultModel } from '../../../../src/runners/catalog-remote.mjs'; // 회사 기본 모델 검증 — 턴과 같은 alias·유효 목록
import { userDisplayName } from '../../../../src/user-name.mjs'; // 명패 사용자 줄(M10) — 저장 값이 기본값('captain')이면 이 이름

ensureScheduler(); // 앱 사용이 시작되면 루틴 스케줄러 상주
ensureGateway(); // 메신저 게이트웨이(텔레그램/슬랙) 상주

export async function GET(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    // ?light=1 — 회사·크루만(사이드바 30초 폴·크루 대화창 진입용). 기억 1만 건 listDocs(첫 로드 ≈0.5~1초, 이후 캐시 수십 ms)·집계는 데크만 쓴다.
    // 잔여 한도(limits)는 light에도 싣는다 — 크루 대화창 입력줄 게이지가 쓴다(K92). 자격 파일 + 작은 JSON 하나라 가볍다.
    const light = new URL(req.url).searchParams.get('light') === '1';
    const [company, { agents, broken }, docs, usage, delegations, limits] = await Promise.all([
      loadCompany(ws), scanAgents(ws),
      light ? [] : listDocs(ws), light ? null : readUsageSummary(ws), light ? [] : readDelegations(ws), readRunnerLimits(ws).catch(() => []),
    ]);
    // 크루별 마지막 대화 시각 — chats/<slug>.json mtime(스레드 영속화의 단일 파일). 사이드바 안읽음 배지 판정용.
    // 대화 파일이 없으면(신규 크루) 필드 자체를 생략 — 클라이언트가 "기록 없음"으로 본다.
    const chatsDir = paths(ws).chats;
    await Promise.all(agents.map(async (a) => {
      try { a.chatTs = (await stat(join(chatsDir, `${a.slug}.json`))).mtimeMs; } catch { /* 대화 없음 */ }
    }));
    if (light) return Response.json({ company, agents, broken, limits, light: true }); // broken = 못 읽은 크루 카드 { count, names }(L2)
    const { deg, ...link } = linkStats(docs); // 1회 계산 — 다이얼·칩·표 열이 같은 셈법을 본다
    return Response.json({
      company, agents, broken,
      userName: await userDisplayName(ws, { company }).catch(() => null), // 파일만 읽는다(DB 호출 0). 상주·회사 노드는 null
      memories: docs.slice(0, 6).map((d) => ({ ...d, deg: deg.get(d.rel) ?? 0 })), // 표 "연결" 열 = 해석 후 차수
      memoryCount: docs.length,
      stats: docStats(docs, link),
      usage, delegations, limits,
    });
  } catch (e) {
    // AUTH off(로컬 모드)에선 guardCompany가 회사 존재를 안 보므로 부재 404는 이 catch가 담당한다.
    // 단 **없음**(company.json ENOENT·규칙 밖 id)만 404 — 손상·권한·일시 읽기 실패까지 404로 돌려주면 화면이
    // '회사를 찾을 수 없습니다'로 바뀌어 회사가 사라진 것처럼 보였다(F3, 2026-10-05). 그 밖은 500(다시 시도 대상).
    if (e?.code === 'ENOENT' || /잘못된 워크스페이스 id|워크스페이스 경계/.test(String(e?.message))) return authError('company_not_found', await requestLang());
    console.error('[argo] 회사 정보 읽기 실패:', e?.code ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('company_load_failed', await requestLang());
  }
}

/** 회사 정보 수정 — 이름·월 예산(USD, 0=무제한)·기본 러너(defaultRunner)·기본 모델(defaultModel) 등. */
export async function PUT(req, { params }) {
  try {
    // CSRF — 이 라우트는 fullAuto·credSync 등 회사 설정을 바꾼다(분리 검수 MEDIUM, 2026-09-26).
    // 로컬 모드에선 guardCompany가 인증 장벽이 아니라, 악성 페이지의 simple POST/PUT이 사장 클릭 없이
    // 설정을 바꿀 수 있다 — approvals·connectors 라우트와 같은 패턴으로 막는다.
    const csrf = csrfDenied(req); if (csrf) return csrf;
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { name, budgetUsd, lang, crewPinned, crewOrder, aliases, defaultRunner, defaultModel, credSync, computerUse, fullAuto } = await req.json();
    const patch = {};
    if (credSync !== undefined) {
      // 자격 증명(러너 로그인·봇 토큰·MCP env) 클라우드 동기화 — false만 옵트아웃(부재/true = 현행 유지).
      // false로 바꾸면 다음 사이클이 클라우드 사본을 마커로 회수한다(src/sync.mjs noSecrets).
      if (typeof credSync !== 'boolean') return Response.json({ error: 'credSync는 boolean이어야 합니다' }, { status: 400 });
      patch.credSync = credSync;
    }
    if (aliases !== undefined) {
      // '/' 커맨더 사용자 별칭 — [{cmd, text}]. cmd는 슬래시 뒤 토큰(한글 허용), text는 입력창에 넣을 지시.
      if (!Array.isArray(aliases)) return Response.json({ error: '별칭 목록은 배열이어야 합니다' }, { status: 400 });
      const seen = new Set();
      patch.aliases = aliases
        .filter((a) => a && typeof a.cmd === 'string' && typeof a.text === 'string'
          && /^[a-z0-9가-힣_-]{1,24}$/i.test(a.cmd.trim()) && a.text.trim().length >= 1 && a.text.length <= 2000)
        .map((a) => ({ cmd: a.cmd.trim().toLowerCase(), text: a.text.trim() }))
        .filter((a) => !seen.has(a.cmd) && seen.add(a.cmd))
        .slice(0, 50);
    }
    if (name !== undefined) {
      if (!name.trim()) return apiError('company_name_required', await requestLang());
      patch.name = name.trim();
    }
    if (crewPinned !== undefined) {
      // 고정 크루 slug 목록 — 배열·slug 형식·중복제거·상한만 통과시킨다(임의 데이터 기입 차단).
      if (!Array.isArray(crewPinned)) return Response.json({ error: '고정 목록은 배열이어야 합니다' }, { status: 400 });
      patch.crewPinned = [...new Set(crewPinned.filter((s) => typeof s === 'string' && /^[a-z0-9-]{1,64}$/.test(s)))].slice(0, 50);
    }
    if (crewOrder !== undefined) {
      // 사이드바 크루 표시 순서(slug 배열) — crewPinned와 동일 검증 규칙(배열·slug 형식·중복 제거·상한).
      if (!Array.isArray(crewOrder)) return Response.json({ error: '순서 목록은 배열이어야 합니다' }, { status: 400 });
      patch.crewOrder = [...new Set(crewOrder.filter((s) => typeof s === 'string' && /^[a-z0-9-]{1,64}$/.test(s)))].slice(0, 200);
    }
    if (lang !== undefined) {
      if (lang !== 'ko' && lang !== 'en') return apiError('company_lang_invalid', await requestLang());
      patch.lang = lang; // 시스템(크루 생성) 언어 — 크루 답변·기억이 이 언어를 따른다
    }
    if (computerUse !== undefined) patch.computerUse = computerUse === true; // 컴퓨터 유즈 옵트인 — 불리언만(문자열 'true' 등은 꺼짐으로)
    // 풀 오토 모드(회사 단위 스위치, 유건 확정 2026-09-26) — 기본 꺼짐, 불리언만. company.json은
    // 이미 크루 셸 쓰기 금지 목록(WS_CONTROL_FILES, permission-gate.mjs)에 있어 이 값도 같은 가드를 받는다.
    if (fullAuto !== undefined) patch.fullAuto = fullAuto === true;
    if (budgetUsd !== undefined) {
      const n = Number(budgetUsd);
      if (!Number.isFinite(n) || n < 0) return apiError('company_budget_invalid', await requestLang());
      patch.budgetUsd = n;
    }
    // ponytail: 회사 기본 러너(K1, 유건 지시 2026-08-08). 빈 문자열 = 해제(기존 순서 폴백).
    if (defaultRunner !== undefined) {
      patch.defaultRunner = typeof defaultRunner === 'string' && defaultRunner.trim() ? defaultRunner.trim() : '';
    }
    // 회사 기본 모델(2026-12-08 유건 "설정쪽에서 기본 러너와 모델 선택해놓는 기능 넣어줘"). '' = 그 러너의 기본 모델.
    // 검증 기준 러너 = 이번 요청의 defaultRunner(보냈으면) 아니면 저장된 값. 단종 id는 대체 id로 저장, 모르는 id·기본 러너 없음은 400.
    // 러너만 바꾸고 모델을 안 보냈으면 옛 러너의 모델이라 비운다. 적용 판정은 턴 쪽(catalog-remote resolveTurnModel — 실제로 도는 러너가 기본 러너일 때만).
    // 검증·비우기는 잠금 안의 최신 값으로 한다(updateCompany 함수 patch — 동시에 온 러너 변경과 모델 저장이 엇갈려 다른 러너의 모델이 남지 않게, 분리 검수 LOW).
    if (defaultModel !== undefined) await loadRemoteCatalog({ timeoutMs: 2000 }).catch(() => null); // /api/runners와 같은 2s — 화면이 보여 준 목록(오버레이 반영)으로 검증
    const company = await updateCompany(ws, (cur) => {
      const runnerId = patch.defaultRunner !== undefined ? patch.defaultRunner : (cur?.defaultRunner ?? '');
      if (defaultModel !== undefined) {
        const v = validateCompanyDefaultModel(runnerId, defaultModel, undefined, ws);
        if (!v.ok) throw Object.assign(new Error(v.code), { errorCode: v.code });
        return { ...patch, defaultModel: v.model };
      }
      return (cur?.defaultRunner ?? '') !== runnerId && cur?.defaultModel ? { ...patch, defaultModel: '' } : patch;
    });
    if (patch.credSync !== undefined) nudgeSync(); // 회수/재개를 다음 8초 대기 없이 즉시 반영
    return Response.json({ company });
  } catch (e) {
    return apiErrorFrom(e, await requestLang()); // 사전에 있는 코드(회사 기본 모델 검증)는 표시 언어 문구 + errorCode, 그 밖은 종전처럼 원문 400
  }
}

/** 회사 보관 — 삭제 대신 workspaces/.archive/로 이동(복구 가능). */
export async function DELETE(_req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    await archiveCompany(ws);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 400 });
  }
}
