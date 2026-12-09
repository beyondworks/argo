// 계정 스코프 러너 연결(온보딩) — 회사 생성 전 "로그인 → 러너 연결 → 회사 만들기" 순서를 위한 관문.
import { isRetiredRunner } from '../../../../src/runners/catalog.mjs'; // 제공 종료 러너만 거절(숨김≠종료 — http는 카드 전용 숨김)
// 회사 keys 라우트(companies/[ws]/keys)와 같은 계약이되, 가드가 로그인만 요구하고(회사 불요)
// 저장 대상이 그 사용자의 계정 스코프(WS_ROOT/.account-secrets-{uid}.json)다. 회사 생성 시 seedRunnerCreds가 복사한다.
// 응답에는 평문 대신 마스킹만 실린다(보안 규칙).
import {
  accountScope, runnerStatus, saveRunnerCred, clearRunnerCred,
  maskCred, verifyRunnerCred, oauthFormatError, detectRunners, RUNNER_AUTH, hostOptInAllowed, normalizePastedCred,
  probeGeminiHostOAuth } from '../../../../src/runners.mjs';
import { currentUser, tenantDenied, authError, requestLang } from '../../../auth.mjs';

/** 로그인 가드 — 회사 소유권 검사 없이 인증만(companies POST와 동일 패턴).
    통과 시 { scope }(그 사용자의 계정 스코프 — 사용자별 파일 격리), 위반 시 { denied: Response }. */
async function guardAccount() {
  const user = await currentUser();
  const lang = await requestLang();
  if (!user) return { denied: authError('auth_required', lang) };
  const td = tenantDenied(user, lang); if (td) return { denied: td };
  return { scope: accountScope(user.id) };
}

/** 상태 — 러너별 계정 연결 + 호스트 로그인 여부 + 지원 인증 방식. */
export async function GET() {
  const g = await guardAccount(); if (g.denied) return g.denied;
  return Response.json({ runners: await runnerStatus(g.scope) });
}

/** 저장 — { runner, type:'apikey'|'oauth', value, verify?, lang? }. 검증 규칙은 회사 라우트와 동일. */
export async function PUT(req) {
  try {
    const g = await guardAccount(); if (g.denied) return g.denied;
    const body = await req.json();
    const { type = 'apikey', value, verify, lang = 'ko' } = body;
    const runner = body.runner === 'claude' && type === 'apikey' ? 'claude-api' : body.runner; // Claude 구독·API 키 분리(2026-12-09) — 회사 키 라우트와 같은 호환 분기
    const meta = RUNNER_AUTH[runner];
    if (!meta) throw new Error('알 수 없는 러너');
    if (isRetiredRunner(runner)) throw new Error('더 이상 제공되지 않는 러너입니다'); // 숨김(gemini) — 회사 라우트와 같은 거절(재검수 MEDIUM-2)
    // host — "이 컴퓨터 로그인 사용" 명시 옵트인(codex/gemini). 회사 라우트와 동일 검증·마커 저장.
    if (type === 'host') {
      if (!hostOptInAllowed(runner)) throw new Error('이 환경에서는 이 컴퓨터 로그인 사용을 쓸 수 없습니다'); // claude는 데스크톱 번들에서 제외(키체인)
      const host = (await detectRunners(true))[runner]; // 캐시 우회 — 방금 로그인한 CLI를 예열 캐시가 60초 오거절하지 않게(감사 2026-07-20)
      if (!host?.installed) throw new Error('이 컴퓨터에서 해당 CLI가 감지되지 않습니다 — 먼저 설치해 주세요');
      if (!host?.authed) throw new Error('이 컴퓨터의 CLI가 로그인돼 있지 않습니다 — 터미널에서 로그인 후 다시 시도해 주세요');
      // gemini 개인 OAuth 부적격(구글 신형 CLI 차단) 확정이면 '연결됨' 금지 — 회사 라우트와 대칭
      if (runner === 'gemini') {
        const hp = await probeGeminiHostOAuth();
        if (hp.ok === false && hp.reason === 'gemini-license') {
          // 라이선스 차단은 개인 OAuth 폐기와 다른 사유 — 같은 메시지를 쓰면 오안내(검수 #1 host 축)
          throw new Error('이 컴퓨터의 구글 계정은 Gemini Code Assist를 쓸 수 없어(라이선스 없음·개인 무료 경로 부적격) 구독 방식 턴이 모두 실패합니다 — API 키로 연결해 주세요(Google AI Studio에서 무료 발급)');
        }
        if (hp.ok === false) {
          throw new Error('이 컴퓨터의 Gemini 로그인(개인 OAuth)은 구글이 최신 CLI에서 지원을 중단해 사용할 수 없습니다 — API 키로 연결해 주세요(Google AI Studio에서 무료 발급)');
        }
      }
      await saveRunnerCred(g.scope, runner, 'host', 'host');
      return Response.json({ ok: true, runner, connected: true, type: 'host', masked: '' });
    }
    if (!meta.methods.includes(type)) throw new Error(`${runner}는 ${type} 방식을 지원하지 않습니다`);
    // 정규화 — 터미널 줄바꿈이 섞인 복사본을 자기치유(내부 공백 제거). 회사 라우트와 대칭(2026-07-20 신고).
    const v = normalizePastedCred(value);
    if (!v) throw new Error('키 또는 토큰을 붙여넣어 주세요');
    if (type === 'apikey' && meta.apikeyPrefix && !v.startsWith(meta.apikeyPrefix)) {
      throw new Error(`${meta.apikeyPrefix} 로 시작하는 키를 붙여넣어 주세요`);
    }
    if (type === 'oauth') {
      // 형식이 다른 값이 저장을 통과하면 모든 턴이 401로만 드러난다 — 회사 라우트와 대칭(계정엔 회사 lang이 없어 요청 lang 사용)
      const fmtErr = oauthFormatError(runner, v, lang === 'en' ? 'en' : 'ko');
      if (fmtErr) throw new Error(fmtErr);
    }
    // 실검증은 항상 — '저장만' 무효 자격의 거짓 '연결됨' 함정 제거(회사 라우트와 대칭, 2026-07-20).
    // 네트워크 불가(ok:null)만 형식 검증으로 저장. verify 파라미터는 하위호환으로 수용만(무시).
    {
      const r = await verifyRunnerCred(runner, type, v);
      if (r.ok === false) {
        // 라이선스 차단은 자격 무효와 다르다 — 회사 라우트와 대칭(재발급 오안내 방지)
        if (r.reason === 'gemini-license') {
          throw new Error(lang === 'en'
            ? 'This Google account has no Gemini Code Assist license, so Google blocks subscription-based turns (verified at connect time). Use a Gemini API key instead, or sign in with an account that has the license.'
            : '이 구글 계정에는 Gemini Code Assist 라이선스가 없어 구독 방식 사용을 구글이 차단합니다(연결 시점 실검증). Gemini API 키 방식으로 연결하거나, 라이선스가 있는 계정으로 로그인해 주세요.');
        }
        throw new Error(lang === 'en'
          ? 'This credential failed authentication — it may be expired, revoked, or mis-issued. Please issue a new one and paste it again.'
          : '이 자격이 인증에 실패했습니다 — 만료·철회됐거나 잘못 발급된 값입니다. 새로 발급해 다시 붙여넣어 주세요.');
      }
    }
    await saveRunnerCred(g.scope, runner, type, v);
    return Response.json({ ok: true, runner, connected: true, type, masked: maskCred(v) });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 400 });
  }
}

/** 제거 — { runner } (쿼리 또는 바디). */
export async function DELETE(req) {
  try {
    const g = await guardAccount(); if (g.denied) return g.denied;
    const runner = new URL(req.url).searchParams.get('runner') || (await req.json().catch(() => ({}))).runner;
    if (!RUNNER_AUTH[runner]) throw new Error('알 수 없는 러너');
    await clearRunnerCred(g.scope, runner);
    return Response.json({ ok: true, runner, connected: false });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 400 });
  }
}
