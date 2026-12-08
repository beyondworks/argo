// 1:1 대화 라우트(app/api/companies/[ws]/chat/route.js) 행동 시험용 chat() 스텁 — 그 라우트가 임포트하는 src/chat.mjs만 이 파일로 바꿔 끼운다(리졸브 훅).
// 실 러너를 부르지 않고(자격·비용·로그인 창 0) 라우트가 러너에 넘긴 지시문(prompt)을 기록한다. room-chat-stub.mjs와 같은 방식.
// 사용법: register(new URL('./helpers/chat-route-stub.mjs', import.meta.url)) 뒤 라우트를 동적 임포트하고, 같은 URL을 임포트해 state를 읽는다.
const SELF = import.meta.url;
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '../../../../../src/chat.mjs' && /\/app\/api\/companies\/(%5B|\[)ws(%5D|\])\/chat\/route\.js$/.test(context.parentURL ?? '')) return { url: SELF, shortCircuit: true };
  return nextResolve(specifier, context);
}

// fail — 값이 있으면 chat()이 그 오류를 던진다(실패 턴 저장 경로)
export const state = { calls: [], fail: null };
export async function chat(wsId, slug, prompt, sessionId, opts = {}) {
  state.calls.push({ wsId, slug, prompt, sessionId, opts });
  if (state.fail) throw state.fail;
  return { reply: `${slug} 답변`, sessionId: 'sess-1', handover: null, artifacts: [] };
}
