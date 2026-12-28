// 인증 계층 — env가 있으면 켜지고, 없으면 로컬 1인 모드 그대로(회귀 0)라는 게이트가 원칙.
// 코어(src/*.mjs)는 인증을 모른다 — 요청 문맥(쿠키)이 필요한 이 계층은 라우트/미들웨어에서만 임포트한다.
// env: NEXT_PUBLIC_SUPABASE_URL · NEXT_PUBLIC_SUPABASE_ANON_KEY (.env.local 또는 배포 env — 값 평문 기록 금지)
import { readFile } from 'node:fs/promises';
import { cookies, headers } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { paths, updateCompany } from '../src/workspace.mjs';
import { loadDeviceSession } from '../src/devicesession.mjs';
import { isLoopbackHost } from '../src/proxy-origin.mjs';
import { AUTH_ON, TENANT, authError, tenantDenied, resolveUser } from './authmsg.mjs';
import { apiError } from './apimsg.mjs';

// 요청 스코프가 필요 없는 판정·응답 조립(authError·CSRF·테넌트·표시 언어)은 authmsg.mjs로 내렸다 —
// next/headers 없는 순수 계층이라 node --test로 행동을 잠근다. 라우트의 임포트 표면은 그대로 유지.
export { AUTH_ON, authError, authText, langFromCookieHeader, csrfDenied, tenantDenied, resolveUser, signoutPlan } from './authmsg.mjs';

// 기기 세션 쓰기 경로 공통 게이트 — 정의는 src/proxy-origin.mjs 하나다(미들웨어·서버 문턱과 같은 판정). 라우트의 임포트 표면은 그대로 유지.
// X-Forwarded-Host는 신뢰하지 않는다(host 헤더만 검사) — 원격이 이 헤더를 위조해 루프백을 가장할 수 있어서다.
// Host 자체를 위조해 리버스 프록시로 들어오는 요청은 서버 문턱(src/agent-peer.mjs denyProxiedLoopback)이 라우트보다 먼저 거절한다.
export { isLoopbackHost } from '../src/proxy-origin.mjs';

/** 요청의 표시 언어(argo-lang 쿠키 — i18n Provider가 localStorage 값을 미러). 가드 오류 문구를
    사용자 화면 언어로 내리기 위한 것. 쿠키 없음(구버전 클라이언트·curl·게이트웨이)·요청 스코프 밖은 ko. */
export async function requestLang() {
  try {
    const store = await cookies();
    return store.get('argo-lang')?.value === 'en' ? 'en' : 'ko';
  } catch { return 'ko'; }
}

/** 현재 로그인 사용자. 인증 off = 로컬 1인 모드('local'). 인증 on + 미로그인 = null.
    순서 계약(2026-08-06): **쿠키 세션 > 기기 세션 > 게스트.** 같은 순서를 쓰는 소비자:
    me/billing·me/billing/portal(accessToken)·feedback — 갈리면 인가와 토큰 조달이 다른 계정이
    된다(분리 검수 HIGH: 포털 링크 오발급). 이 순서가 실제로 갈리는 곳은 **비루프백 노출 구성**
    (ARGO_HOST=0.0.0.0 등)이다 — 쿠키 로그인 사용자 B가 기기 주인 A로 해석되던 것을 닫는다.
    루프백(데스크톱·상주)에서는 sb-* 세션 쿠키가 애초에 생성되지 않는다(auth/callback·confirm이
    기기 연동 모드에서 setAll 무동작 — 기기 파일이 단일 소유자). 그래서 로컬의 "다른 계정으로
    로그인" 증상 해소는 이 순서가 아니라 **로그인 시 기기 재바인딩**(callback의 saveDeviceSession
    덮어쓰기)의 결과다 — 이전 주인은 이 기기에서 로그아웃되며, 재바인딩 확인 관문은 별도 과제.
    데스크톱 앱 웹뷰는 sb-* 쿠키가 없어 기존처럼 기기 세션으로 떨어진다(회귀 0).
    원격(2026-12-05): Host가 루프백이 아닌 요청(리버스 프록시 뒤·LAN 노출)은 기기·게스트 신원을 받지 못하고, 쿠키 세션도 이 기기의
    주인 계정일 때만 통과한다 — 판정은 authmsg.mjs resolveUser(순수, test/proxy-origin.test.mjs)가 한다. */
export async function currentUser() {
  return (await requestIdentity()).user;
}

/** 요청의 신원과 거절 사유 — { user, denied }. 재료를 요청에서 모아 resolveUser에 넘긴다. guardCompany는 denied로 문구를 가른다. */
async function requestIdentity() {
  if (!AUTH_ON) return { user: { id: 'local', email: '' }, denied: null };
  const store = await cookies();
  let cookieUser = null;
  // sb-* 쿠키가 있을 때만 GoTrue 왕복 — 무쿠키 요청(데스크톱 다수)이 매번 ~160ms를 내지 않게
  // (미들웨어 지름길과 같은 근거 2026-07-24). 만료·무효 쿠키면 user null → 기기 세션 폴백.
  if (store.getAll().some((c) => c.name.startsWith('sb-'))) {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll: () => store.getAll(), setAll: () => { /* 라우트에서는 세션 갱신 안 함 — 미들웨어 담당 */ } } },
    );
    const { data: { user } } = await supabase.auth.getUser();
    if (user) cookieUser = { id: user.id, email: user.email ?? '' };
  }
  const hostLoopback = isLoopbackHost((await headers()).get('host'));
  let deviceUser = null;
  let guest = false;
  // 기기 연동 모드 — 이 기기가 귀속된 계정(로그인=연동). 워커(TENANT)는 쿠키 경로 전용.
  // 루프백에서는 쿠키 세션이 없을 때의 신원이고, 원격에서는 쿠키 세션과 대조할 주인이다.
  if (!TENANT && (!cookieUser || !hostLoopback)) {
    const dev = loadDeviceSession();
    if (dev) deviceUser = { id: dev.user.id, email: dev.user.email };
  }
  // 게스트(로컬 전용) 폴백 — 실로그인(기기 세션·쿠키 세션)이 전부 없을 때만. 로컬 모드와 같은 신원.
  // 파일이 권한의 근거(gueststate), 쿠키는 미들웨어 UX 게이트일 뿐 — 기기 세션 모델과 같은 계약.
  if (!TENANT && hostLoopback && !cookieUser && !deviceUser) {
    const { guestModeOn } = await import('../src/gueststate.mjs'); // 동적 — edge 번들 오염 방지 관례
    guest = guestModeOn();
  }
  return resolveUser({ tenant: TENANT, hostLoopback, cookieUser, deviceUser, guest });
}

/** 회사 소유권 가드 — 위반 시 Response를 돌려준다(핸들러가 그대로 return). 통과 시 null.
    레거시 회사(ownerId 없음 — 로컬 시절 생성)는 아무에게나 귀속되지 않는다. 로컬→클라우드 이행을 위해
    ARGO_ADOPT_OWNER(이메일)와 현재 사용자 이메일이 일치할 때만 최초 소유자로 귀속한다 — 그 외엔 403. */
export async function guardCompany(wsId) {
  const { user, denied } = await requestIdentity();
  const lang = await requestLang(); // 거부 문구는 사용자 화면 언어로 (test/auth-guard-lang.test.mjs)
  if (denied === 'remote_owner_only') return authError('remote_owner_only', lang); // 원격에서 이 기기의 주인이 아닌 계정 — "로그인하세요"가 아니라 이유를 말한다
  if (!user) return authError('auth_required', lang);
  if (!AUTH_ON) return null;
  const td = tenantDenied(user, lang); if (td) return td; // 테넌트 바인딩 — 소유권 검사보다 먼저
  let meta;
  try {
    meta = JSON.parse(await readFile(paths(wsId).company, 'utf8'));
  } catch (e) {
    // 없음(ENOENT)·규칙 밖 id만 404 — 손상·권한·잠김·읽기 실패(EACCES·EBUSY·EMFILE·JSON 파싱)까지 404로 돌려주면 화면이 '회사를 찾을 수 없습니다'로 바뀌어
    // 회사가 사라진 것처럼 보인다. 인증 꺼짐(라우트의 catch)은 이미 이렇게 갈랐는데 이 가드가 그보다 먼저 읽어 인증 켜짐(출하 구성)에서는 효과가 없었다(UH1, F3).
    if (e?.code === 'ENOENT' || /잘못된 워크스페이스 id|워크스페이스 경계/.test(String(e?.message))) return authError('company_not_found', lang);
    console.error('[argo] 회사 정보 읽기 실패(가드):', e?.code ?? e?.name ?? '', String(e?.message ?? e).slice(0, 200));
    return apiError('company_load_failed', lang);
  }
  // 게스트(로컬 전용) — 주인 없는(로컬 생성) 회사만 접근. 계정 귀속 회사는 로그인해야 열린다.
  if (user.id === 'local') {
    return meta.ownerId ? authError('company_linked', lang) : null;
  }
  if (!meta.ownerId) {
    const adopt = process.env.ARGO_ADOPT_OWNER?.trim().toLowerCase();
    if (adopt && user.email && adopt === user.email.trim().toLowerCase()) {
      // 잠금 안에서 귀속 — 사이에 생긴 변경을 덮지 않고, 그새 다른 주인이 생겼으면 통과시키지 않는다
      const owned = await updateCompany(wsId, (c) => (c.ownerId ? {} : { ownerId: user.id })).catch(() => null); // 그새 보관되면 없는 회사
      if (!owned) return authError('company_not_found', lang);
      return owned.ownerId === user.id ? null : authError('company_forbidden', lang);
    }
    return authError('company_forbidden', lang);
  }
  if (meta.ownerId !== user.id) {
    return authError('company_forbidden', lang);
  }
  return null;
}
