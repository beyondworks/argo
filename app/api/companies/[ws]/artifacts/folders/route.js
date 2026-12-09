// 아티팩트 폴더 만들기 — POST { name } → { folder, created, folders }. 같은 이름(대소문자 무시)이 있으면 그것을 돌려준다(created:false, 200).
// 폴더는 표지일 뿐 디스크 폴더가 아니다(src/artifact-list.mjs).
import { createArtifactFolder } from '../../../../../../src/artifact-list.mjs';
import { guardCompany, csrfDenied, requestLang } from '../../../../../auth.mjs';
import { apiError } from '../../../../../apimsg.mjs';
import { artifactFailure } from '../failure.mjs';

export async function POST(req, { params }) {
  const { ws } = await params;
  const csrf = csrfDenied(req); if (csrf) return csrf;
  const denied = await guardCompany(ws); if (denied) return denied;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return apiError('artifact_folder_name_invalid', await requestLang());
  try {
    const r = await createArtifactFolder(ws, body.name);
    return Response.json(r, { status: r.created ? 201 : 200 });
  } catch (e) {
    return artifactFailure(e, '폴더 만들기');
  }
}
