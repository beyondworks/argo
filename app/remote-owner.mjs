// 원격(비루프백 Host) 로그인의 주인 대조 — /auth/callback·/auth/confirm 공통.
// 규칙은 authmsg.mjs resolveUser 하나다(요청 신원 결정과 같은 판정) — 여기서는 방금 만든 세션의 계정을 이 기기의 주인(기기 세션)과 맞대 본다.
// next 런타임 무의존이라 node --test로 행동을 잠근다(test/proxy-origin.test.mjs).
import { loadDeviceSession } from '../src/devicesession.mjs';
import { resolveUser } from './authmsg.mjs';

/** 이 계정이 원격으로 로그인해도 되는가 — 이 기기의 주인(기기 세션의 계정)일 때만 true. 주인이 없는 기기는 false. opts._load는 시험용 주입. */
export function remoteLoginAllowed(sessionUserId, { _load = loadDeviceSession } = {}) {
  const dev = _load();
  const { user } = resolveUser({
    tenant: null,
    hostLoopback: false,
    cookieUser: sessionUserId ? { id: sessionUserId } : null,
    deviceUser: dev?.user?.id ? { id: dev.user.id } : null,
  });
  return !!user;
}
