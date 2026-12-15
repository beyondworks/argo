// 이 컴퓨터에 직접 붙은 요청과 리버스 프록시를 거친 요청을 가르는 순수 판정(node·edge 무의존).
//
// 왜 있나(2026-12-05 실측 — 맥 상주 :3001 앞의 `tailscale serve`): 이 서버는 Host 헤더가 루프백이면 "이 컴퓨터의 요청"으로 보고
// 기기 표지 쿠키(argo-device=1, 상수)·기기 세션으로 주인 신원을 준다. 그런데 같은 컴퓨터의 리버스 프록시는 **원격 클라이언트가 보낸 Host를
// 그대로 넘긴다**(tailscale serve는 TLS SNI로 길을 고르고 Host는 들어온 값 그대로 전달). tailnet의 다른 기기가 `Host: 127.0.0.1:3001`과
// 표지 쿠키를 붙여 보내자 로그인 없이 /api/me·/api/companies가 200으로 열렸다(읽기 — 변경은 프로세스 판정이 우연히 막고 있었다).
//
// 판정 재료: 리버스 프록시는 전달 헤더(X-Forwarded-*·Forwarded·X-Real-IP 등)를 **덧붙이고**, 원격 클라이언트는 프록시가 붙인 헤더를
// 지울 수 없다. 직접 붙은 브라우저·앱 웹뷰·SSH 터널은 이런 헤더를 보내지 않는다. 그래서 "전달 헤더가 있는데 Host가 루프백"인 요청은
// 프록시 뒤에서 이 컴퓨터를 가장한 요청이다 — 서버 문턱(src/agent-peer.mjs)에서 거절한다.
// ⚠ Next는 미들웨어·라우트에 넘기기 전에 x-forwarded-host/proto/for를 **스스로 채운다**(직접 연결이어도 있다). 그래서 이 판정은
//   Next보다 앞(원본 http 요청)에서만 쓸 수 있다 — 미들웨어·라우트에서 viaProxy를 부르지 않는다.
// 한계(정직 표기): 전달 헤더를 붙이지 않으면서 Host를 뒤 서버 주소로 바꿔 넘기는 프록시(nginx 기본 `proxy_pass` 등)는 헤더로 가를 수 없다
//   — 그런 구성은 지원하지 않는다(docs/selfhost.md). 근본 대책은 상수 표지 쿠키를 기기 비밀로 바꾸는 것이다(후속).

/** Host 헤더가 루프백인가. X-Forwarded-Host는 보지 않는다(원격이 위조할 수 있다). 미들웨어(edge)·라우트·서버 문턱이 이 하나를 쓴다. */
export const isLoopbackHost = (host) => /^(127\.0\.0\.1|localhost|\[::1\]|::1)(:\d+)?$/.test(host || '');

// 리버스 프록시가 붙이는 전달 헤더 — tailscale serve·funnel(X-Forwarded-For/Host/Proto·Tailscale-*), Caddy·ngrok·Traefik(X-Forwarded-*),
// cloudflared(CF-Connecting-IP·X-Forwarded-*), nginx·HAProxy 설정 시(X-Forwarded-For·X-Real-IP), RFC 7239(Forwarded).
// Via는 넣지 않는다 — 정방향 프록시·디버깅 프록시도 붙여서 직접 쓰는 사람을 오거절할 수 있다.
const FORWARDED_EXACT = new Set(['forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', 'fly-client-ip']);
const FORWARDED_PREFIX = ['x-forwarded-', 'tailscale-'];

/** 요청이 리버스 프록시를 거쳤다는 표시가 있는가(순수). headers는 node http의 req.headers(소문자 키 객체). */
export function viaProxy(headers) {
  for (const name of Object.keys(headers ?? {})) {
    const k = name.toLowerCase();
    if (FORWARDED_EXACT.has(k) || FORWARDED_PREFIX.some((p) => k.startsWith(p))) return true;
  }
  return false;
}

/** 프록시를 거쳤는데 이 컴퓨터 주소(루프백 Host)를 내세우는 요청인가 — 서버 문턱에서 거절할 대상(순수). */
export const proxiedLoopbackClaim = (headers) => viaProxy(headers) && isLoopbackHost(headers?.host);

/** 프록시 뒤의 원격 사용자 요청인가 — 전달 헤더가 있고 Host가 이 컴퓨터 주소가 아니다(순수). 기기·게스트 신원 없이 쿠키 세션으로만 인증된다. */
export const remoteViaProxy = (headers) => viaProxy(headers) && !isLoopbackHost(headers?.host);
