// 로그아웃 — 세션 쿠키 제거 후 로그인 화면으로.
import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { publicUrl } from '../../http-origin.mjs';
import { clearDeviceSession } from '../../../src/devicesession.mjs';
import { clearAccountKey } from '../../../src/accountkey.mjs';
import { authError, requestLang, isLoopbackHost, signoutPlan } from '../../auth.mjs';

// CSRF 방어 — same-origin(Origin/Referer가 요청 host와 일치)만 허용. 크로스사이트 강제 로그아웃 차단.
function sameOrigin(req) {
  const src = req.headers.get('origin') || req.headers.get('referer');
  if (!src) return false; // Origin·Referer 없는 크로스 요청은 거부
  try { return new URL(src).host === req.headers.get('host'); } catch { return false; }
}

export async function POST(req) {
  // 출처 불일치 = 가드 사전의 cross_origin 계급('잘못된 요청'보다 정확한 문구·표시 언어 지원)
  if (!sameOrigin(req)) return authError('cross_origin', await requestLang());
  const res = NextResponse.redirect(publicUrl(req, '/login'), { status: 303 });
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return NextResponse.redirect(publicUrl(req, '/'), { status: 303 });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => { for (const { name, value, options } of list) res.cookies.set(name, value, options); },
      },
    },
  );
  // 끝낼 범위 — 이 컴퓨터(루프백)의 로그아웃은 종전 그대로, 원격(비루프백 Host)의 로그아웃은 그 브라우저의 세션만(authmsg.mjs signoutPlan).
  // 이 라우트는 로그인 없이 열린다(/auth 공개 경로) — 원격 요청이 기기 세션을 지우게 두면 닿을 수 있는 아무나 이 컴퓨터의 Argo를 로그아웃시킨다.
  const plan = signoutPlan({ tenant: process.env.ARGO_TENANT_OWNER?.trim() || null, hostLoopback: isLoopbackHost(req.headers.get('host')) });
  await supabase.auth.signOut({ scope: plan.scope }).catch(() => {});
  // 기기 연동 해제 — 로그인=연동의 역과정. 이 기기의 세션 파일을 지우고 마커 쿠키를 제거한다.
  // 워커(TENANT)는 기기 세션을 쓰지 않으므로 대상 없음(호출해도 무해하지만 회귀 0 원칙상 명시적으로 건너뜀).
  if (plan.clearDevice) {
    await clearDeviceSession();
    clearAccountKey(); // 방어적 캐시 정리(계정 전환 대비) — 메모리 캐시라 무해, 다음 로그인이 새로 확보
    res.cookies.set('argo-device', '', { path: '/', maxAge: 0 });
  }
  return res;
}
