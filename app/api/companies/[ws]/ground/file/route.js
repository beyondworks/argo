// 그라운드 — 트리에서 고른 md가 아닌 파일의 원본 바이트(md는 기존 GET /vault?rel=). vault 안·심링크 탈출 없음은 resolveVaultFile이 막는다.
// html은 일부러 text/html로 내리지 않는다(files 라우트와 같은 이유 — 앱 오리진에서 스크립트가 돈다). 모르는 형식은 내려받기로 끝난다.
import { readFile } from 'node:fs/promises';
import { resolveVaultFile } from '../../../../../../src/ground/tree.mjs';
import { guardCompany, requestLang } from '../../../../../auth.mjs';
import { apiError } from '../../../../../apimsg.mjs';

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', json: 'application/json',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', mov: 'video/quicktime',
};
const INLINE = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'txt', 'md', 'csv', 'json', 'mp3', 'wav', 'm4a', 'mp4', 'mov']);

export async function GET(req, { params }) {
  const { ws } = await params;
  const denied = await guardCompany(ws); if (denied) return denied;
  const rel = new URL(req.url).searchParams.get('rel') ?? '';
  const file = await resolveVaultFile(ws, rel);
  if (!file) return apiError('ground_file_not_found', await requestLang());
  const name = rel.split('/').pop();
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const inline = INLINE.has(ext) && new URL(req.url).searchParams.get('download') !== '1';
  return new Response(await readFile(file), { headers: {
    'content-type': MIME[ext] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-cache',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
  } });
}
