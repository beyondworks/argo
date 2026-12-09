// 아티팩트 목록·표지(폴더·휴지통) — 코어는 src/artifact-list.mjs. 화면(app/c/[ws]/artifacts)이 열 때 한 번 부른다(폴링 없음).
// GET   ?limit=&cursor= → { items, folders, total, next? } — 휴지통 항목도 hidden:true로 함께 내린다(화면이 휴지통 보기로 가른다).
// PATCH { rels, folder?: string|null, hidden?: boolean } → { updated, ignored } — 원본 파일은 옮기지도 지우지도 않는다.
import { listArtifacts, tagArtifacts } from '../../../../../src/artifact-list.mjs';
import { guardCompany, csrfDenied, requestLang } from '../../../../auth.mjs';
import { apiError } from '../../../../apimsg.mjs';
import { artifactFailure } from './failure.mjs';

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const sp = new URL(req.url).searchParams;
  try {
    return Response.json(await listArtifacts(ws, { limit: sp.get('limit') ?? undefined, cursor: sp.get('cursor') }));
  } catch (e) {
    return artifactFailure(e, '목록');
  }
}

export async function PATCH(req, { params }) {
  const { ws } = await params;
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return apiError('artifact_patch_invalid', await requestLang());
  try {
    return Response.json(await tagArtifacts(ws, { rels: body.rels, folder: body.folder, hidden: body.hidden }));
  } catch (e) {
    return artifactFailure(e, '표지 바꾸기');
  }
}
