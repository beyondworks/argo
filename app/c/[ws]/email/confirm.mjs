// 메일 보내기·초안 보내기·휴지통 비우기의 1회용 확인(백엔드 #1238).
// ① POST email/confirm { op, account, ...그 op 본문 } → { nonce, mode: 'native'|'server', token?, title, body, more? }
// ② native(데스크톱 앱) = invoke('mail_confirm', { req: { ws, nonce } }) → 서명 hex. 앱이 OS 확인 창을 직접 띄우므로 화면 확인 창은 띄우지 않는다.
//    server(앱 밖 브라우저) = 서버가 준 title·body를 줄이지 않고 그대로(pre-wrap) 확인 창에 보인다.
// ③ 실제 send·draftSend·purge 본문에 confirmation: { nonce, sig } 또는 { nonce, token }을 더한다(purge는 confirm: 'purge'도 그대로).
// 샘플(?sample=1)은 mode 'local' — 서버 없이 화면 문구로 확인 창만 띄운다.

/** 확인 응답 + 서명 → 실제 요청에 붙일 confirmation(로컬이면 undefined) */
export function confirmationOf(c, sig) {
  if (!c || c.mode === 'local') return undefined;
  if (c.mode === 'native') return { nonce: c.nonce, sig: String(sig) };
  return { nonce: c.nonce, token: c.token };
}

/** 앱 invoke 오류 문자열 → 코드. denied(사람이 취소)는 null — 조용히 멈춘다 */
export function nativeErrorCode(e) {
  const s = String(e?.message ?? e ?? '');
  if (/denied/i.test(s)) return null;
  if (/unavailable/i.test(s)) return 'confirm_unavailable';
  if (/404|not.?found|expired/i.test(s)) return 'confirm_expired';
  return 'confirm_invalid';
}

/** 앱이 서명한다 — 사람이 취소하면 null, 그 밖의 실패는 code를 단 Error.
    inApp=false — 앱이 띄운 서버를 브라우저 탭으로 연 경우: 서버는 native를 주지만 서명할 앱이 없다. invoke를 부르지 않고 confirm_app_only로 멈춘다 */
export async function nativeSign(ws, nonce, invoke, inApp = true) {
  if (!inApp) throw Object.assign(new Error('confirm_app_only'), { code: 'confirm_app_only' });
  try {
    return String(await invoke('mail_confirm', { req: { ws, nonce } }));
  } catch (e) {
    const code = nativeErrorCode(e);
    if (!code) return null;
    throw Object.assign(new Error(code), { code });
  }
}

// 서버가 쿠키 언어로 쓴 문구를 그대로 보일 오류 — 확인 단계 오류와 받는 사람·보낸 사람 검사
const SERVER_TEXT = new Set(['confirm_required', 'confirm_invalid', 'confirm_used', 'confirm_expired', 'confirm_mismatch', 'confirm_busy', 'too_many_recipients', 'from_not_account']);

/** 오류 → 화면 문구. 서버 문구가 있는 코드는 그 문구, 앱 쪽 확인 실패는 고정 문구, 나머지는 fallback 키 */
export function confirmErrorText(e, L, fallbackKey) {
  if (e?.code === 'confirm_unavailable') return L('email.confirmUnavailable');
  if (e?.code === 'confirm_app_only') return L('email.confirmAppOnly');
  if (SERVER_TEXT.has(e?.code) && e?.serverMessage) return e.serverMessage;
  if (e?.code === 'confirm_expired' || e?.code === 'confirm_used' || e?.code === 'confirm_mismatch') return L('email.confirmAgain');
  return L(fallbackKey);
}
