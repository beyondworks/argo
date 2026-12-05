// next/headers 대역 — 요청 스코프 밖(node --test)에서 인증 켜짐 가드(app/auth.mjs guardCompany)를 실제로 호출하기 위한 것.
// 기본은 쿠키 없는 요청(데스크톱 웹뷰·게스트)과 같다: sb-* 쿠키가 없으니 GoTrue 왕복은 하지 않고, 기기 세션·게스트 폴백으로 내려간다.
// Host 기본값은 이 컴퓨터(루프백) — currentUser가 Host로 원격 여부를 가른다(app/authmsg.mjs resolveUser, 2026-12-05).
// 시험이 요청을 바꾸려면 임포트 전에 globalThis.__argoTestReq = { host, cookies: { 이름: 값 } }을 둔다(test/proxy-route-wiring.test.mjs).
const req = () => globalThis.__argoTestReq ?? {};
export async function cookies() {
  const jar = req().cookies ?? {};
  return { getAll: () => Object.entries(jar).map(([name, value]) => ({ name, value })), get: (name) => (name in jar ? { name, value: jar[name] } : undefined) };
}
export async function headers() { return new Headers({ host: req().host ?? '127.0.0.1:3001' }); }
