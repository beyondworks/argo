// 러너 실행기(CLI) 개별 업데이트 — 설정 → AI 연결의 러너 행이 쓴다(src/runners/tool-update.mjs).
// GET: 버전·최신·진행 상태. POST { runner, action }: update(시작만 — 진행은 GET으로) | reset(앱 기본 버전) | models(모델 목록 다시 받기).
// 실행 파일을 이 컴퓨터에 내려받는 동작이라 호스팅(다중 테넌트) 서버에서는 닫는다.
import { guardCompany } from '../../../../auth.mjs';
import { TOOL_IDS, toolOf, toolStatus, startToolUpdate, resetTool } from '../../../../../src/runners/tool-update.mjs';
import { DISCOVER_RUNNERS, refreshModels } from '../../../../../src/runners/model-discovery.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const gate = async (params) => {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return { denied };
  if (process.env.ARGO_TENANT_OWNER) return { denied: Response.json({ error: 'hosted' }, { status: 404 }) };
  return { ws };
};

export async function GET(req, { params }) {
  const g = await gate(params); if (g.denied) return g.denied;
  const one = toolOf(new URL(req.url).searchParams.get('runner'));
  const list = await Promise.all((one ? [one] : TOOL_IDS).map((id) => toolStatus(id)));
  return Response.json({ tools: Object.fromEntries(list.map((s) => [s.id, s])) }, { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req, { params }) {
  const g = await gate(params); if (g.denied) return g.denied;
  const { runner, action } = await req.json().catch(() => ({}));
  const tool = toolOf(runner);
  if (!tool || !DISCOVER_RUNNERS.includes(runner)) return Response.json({ error: 'unknown_tool' }, { status: 400 });
  try {
    if (action === 'update') startToolUpdate(tool, { after: () => refreshModels(g.ws, runner) });
    else if (action === 'reset') await resetTool(tool);
    else if (action === 'models') return Response.json({ ok: true, count: (await refreshModels(g.ws, runner)).filter((m) => !m.old).length });
    else return Response.json({ error: 'unknown_action' }, { status: 400 });
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e?.code || 'failed', detail: String(e?.message || e).slice(0, 200) }, { status: 400 });
  }
}
