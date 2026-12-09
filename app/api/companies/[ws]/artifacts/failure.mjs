// 아티팩트 라우트(목록·표지·폴더) 공통 — 코어 예외 → 응답.
// 사전 코드(artifact_*)는 표시 언어 문구, 그 밖은 원문 없이 artifact_failed(경로·시스템 원문을 내리지 않는다 — 보관함 라우트와 같은 계약).
import { requestLang } from '../../../../auth.mjs';
import { apiError } from '../../../../apimsg.mjs';

export async function artifactFailure(e, where) {
  const lang = await requestLang();
  if (typeof e?.errorCode === 'string' && e.errorCode.startsWith('artifact_')) return apiError(e.errorCode, lang);
  console.error(`[argo] 아티팩트 ${where} 실패:`, e?.code ?? '', String(e?.message ?? e).slice(0, 200));
  return apiError('artifact_failed', lang);
}
