// argo runner — 러너 실행기(CLI) 버전 보기·개별 업데이트·되돌리기·모델 목록 새로고침. 앱 설정 화면(app/runner-tool.jsx)과 같은 함수를 쓴다.
import { TOOL_IDS, toolOf, toolStatus, updateTool, resetTool } from '../runners/tool-update.mjs';

const M = {
  ko: {
    usage: '사용법: argo runner [update|reset|models <claude|codex|antigravity>]',
    line: (s) => `${s.id}  ${s.version ?? '설치 안 됨'}${s.custom ? ' (따로 업데이트함)' : ''}${s.hasUpdate ? ` → 새 버전 ${s.latest}` : s.selfManaged ? '' : s.latest ? ' · 최신' : ' · 최신 버전 확인 실패'}`,
    stage: { download: '내려받는 중…', verify: '파일 확인 중…', check: 'Argo와 맞는지 시험 중…' },
    done: (r) => (r.changed ? `업데이트했습니다: ${r.from} → ${r.to}` : `이미 최신입니다: ${r.to}`),
    reset: (id) => `${id}를 앱에 든 기본 버전으로 되돌렸습니다.`, models: (l) => `쓸 수 있는 모델 ${l.length}개: ${l.join(', ')}`,
    failed: (m) => `실패했습니다. 지금 버전을 그대로 씁니다: ${m}`, modelsFailed: (m) => `모델 목록을 받지 못했습니다: ${m}`,
  },
  en: {
    usage: 'Usage: argo runner [update|reset|models <claude|codex|antigravity>]',
    line: (s) => `${s.id}  ${s.version ?? 'not installed'}${s.custom ? ' (updated separately)' : ''}${s.hasUpdate ? ` → ${s.latest} available` : s.selfManaged ? '' : s.latest ? ' · up to date' : ' · could not check for updates'}`,
    stage: { download: 'Downloading…', verify: 'Verifying…', check: 'Testing with Argo…' },
    done: (r) => (r.changed ? `Updated: ${r.from} → ${r.to}` : `Already up to date: ${r.to}`),
    reset: (id) => `${id} is back to the built-in version.`, models: (l) => `${l.length} models available: ${l.join(', ')}`,
    failed: (m) => `Failed. The current version stays in use: ${m}`, modelsFailed: (m) => `Couldn't get the model list: ${m}`,
  },
};

/** 반환 true = 성공(종료 코드 0). company()는 모델 목록에만 필요하다(계정별 목록). */
export async function runnerCmd(args, { lang = 'ko', company, log = console.log, error = console.error } = {}) {
  const T = M[lang === 'en' ? 'en' : 'ko'];
  const [action, runner, extra] = args;
  if (!action) { for (const s of await Promise.all(TOOL_IDS.map((id) => toolStatus(id)))) log(T.line(s)); return true; }
  const id = toolOf(runner);
  if (!['update', 'reset', 'models'].includes(action) || !id || extra) { error(T.usage); return false; }
  try {
    if (action === 'update') log(T.done(await updateTool(id, { onStage: (s) => log(T.stage[s] ?? s) })));
    else if (action === 'reset') { await resetTool(id); log(T.reset(id)); }
    else { const { refreshModels } = await import('../runners/model-discovery.mjs'); log(T.models((await refreshModels(await company(), runner)).filter((m) => !m.old).map((m) => m.id))); }
    return true;
  } catch (e) { error((action === 'models' ? T.modelsFailed : T.failed)(String(e?.message ?? e).slice(0, 240))); return false; }
}
