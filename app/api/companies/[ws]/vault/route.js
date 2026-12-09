import { relative, join, resolve, basename, sep } from 'node:path';
import { readFile, rename, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { writeFileAtomic } from '../../../../../src/jsonstore.mjs';
import { listDocs, listProjectDocs, readDoc } from '../../../../../src/hub.mjs';
import { saveNote, updateIndex, noteBody } from '../../../../../src/memory.mjs';
import { groundEnabled, frontmatter } from '../../../../../src/ground/core.mjs';
import { recordHuman, loadHuman, textHash } from '../../../../../src/ground/human.mjs';
import { paths } from '../../../../../src/workspace.mjs';
import { EXPORTS } from '../../../../../src/office-export.mjs';
import { appendEvent } from '../../../../../src/events.mjs';
import { guardCompany, requestLang } from '../../../../auth.mjs';
import { apiError, apiErrorFrom } from '../../../../apimsg.mjs';
import { codedError } from '../../../../../src/coded-error.mjs';

/** 문서 버전 — 내용 해시(16자). mtime은 동기화 수신·링크 덧붙임(writeKeepingMtime)이 되돌려 놓아 변경 판정에 못 쓴다. */
const docVersion = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** notes/ 안의 안전한 절대 경로만 통과 — 기억 통제(편집/삭제)는 주제 노트에만 허용된다. */
function noteFile(ws, rel) {
  const p = paths(ws);
  const file = resolve(p.vault, rel);
  // sep 사용 — Windows resolve()는 백슬래시라 '/' 하드코딩이면 정상 노트도 오차단
  if (!file.startsWith(resolve(p.notes) + sep) || !file.endsWith('.md')) throw codedError('vault_note_only', '주제 노트만 수정할 수 있습니다');
  return file;
}

export async function GET(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const url = new URL(req.url);
    const rel = url.searchParams.get('rel');
    if (rel) {
      try {
        // download=1 — 원문 md를 첨부로(뷰어의 MD 다운로드 버튼). readDoc이 경로 탈출을 이미 막는다.
        // format=docx|xlsx|csv — 기억을 오피스 형식으로(유건 지시 4-2). 외부 의존 없는 src/export.mjs
        const fmt = url.searchParams.get('format');
        if (fmt && EXPORTS[fmt]) {
          const base = (rel.split('/').pop() || 'memory').replace(/\.md$/, '');
          const body = EXPORTS[fmt].make(await readDoc(ws, rel));
          return new Response(body, {
            headers: { 'Content-Type': EXPORTS[fmt].mime, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${base}.${fmt}`)}` },
          });
        }
        if (url.searchParams.get('download') === '1') {
          const name = rel.split('/').pop() || 'memory.md';
          return new Response(await readDoc(ws, rel), {
            headers: {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            },
          });
        }
        const content = await readDoc(ws, rel);
        return Response.json({ rel, content, version: docVersion(content) }); // 편집 저장이 이 버전을 돌려보낸다(F6 충돌 판정)
      } catch (e) {
        // 깨진 위키링크(삭제·이동된 문서) — raw ENOENT는 서버 절대 경로를 UI에 노출한다(SaaS 레이아웃 유출)
        if (e?.code === 'ENOENT') return apiError('vault_doc_not_found', await requestLang()); // 화면 언어 문구(F11) — 서버 경로는 싣지 않는다
        throw e;
      }
    }
    // projects = 크루 산출물(별도 축) — 기억(docs)과 분리 반환. 기억 수·별자리 그래프에 산출물이 섞이지 않는다.
    // 산출물 목록 실패가 기억 뷰까지 무너뜨리지 않게 격벽(릴리스 검수 M-2)
    const [docs, projects] = await Promise.all([listDocs(ws), listProjectDocs(ws).catch(() => [])]);
    let index = '';
    try { index = await readDoc(ws, '_index.md'); } catch {}
    return Response.json({ docs, projects, index });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 400 });
  }
}

/** 지식 노트 직접 작성 — 저장 즉시 기존 기억과 자동 링크. */
export async function POST(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { title, content } = await req.json();
    if (!title?.trim() || !content?.trim()) {
      return Response.json({ error: '제목과 내용이 필요합니다' }, { status: 400 });
    }
    // 신규 작성 — 슬러그 충돌 시 기존 노트를 덮지 않고 접미 번호로 분리 저장(기억 유실 방지).
    const { file, linked } = await saveNote(ws, title, content, { create: true, source: 'human_original' }); // 그라운드 — 사용자가 화면에서 쓴 노트는 확정 층
    return Response.json({ rel: relative(paths(ws).vault, file), linked });
  } catch (e) {
    return Response.json({ error: String(e.message || e) }, { status: 500 });
  }
}

/** 주제 노트 직접 수정 — 사용자가 AI의 기억을 그 자리에서 고친다(통제 원칙). */
export async function PUT(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const { rel, content, baseVersion, force } = await req.json();
    if (!rel || !content?.trim()) return apiError('vault_bad_request', await requestLang());
    const file = noteFile(ws, rel);
    // 충돌 판정(F6, 2026-10-05) — 열 때의 버전(baseVersion)과 지금 내용이 다르면 덮지 않고 409. 편집하는 동안 크루·다른 기기
    // (동기화)가 바꾼 내용이 통째 덮어쓰기로 조용히 사라졌다. force = 사용자가 "내 것으로 덮기"를 고른 저장.
    // baseVersion 없는 요청(옛 화면)은 종전처럼 저장한다. 판정과 쓰기 사이 창은 남는다(파일 잠금 없는 크루 쓰기와 같은 계층).
    if (typeof baseVersion === 'string' && force !== true) {
      const now = await readFile(file, 'utf8').catch((e) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
      if (now !== null && docVersion(now) !== baseVersion) {
        const res = apiError('vault_conflict', await requestLang());
        const body = await res.json();
        return Response.json({ ...body, version: docVersion(now) }, { status: res.status });
      }
    }
    const text = content.endsWith('\n') ? content : `${content}\n`;
    // 그라운드 — 고치기 전 판이 이미 사람 원문으로 확인된 노트일 때만 새 본문을 다시 기록한다. 크루가 머리말만 붙인 노트를 사용자가 한 번 고쳐 저장했다고
    // 확정이 되면 안 된다(재검수 중간-2). 기록 키는 실제 파일 경로(vault 기준).
    const noteRel = relative(paths(ws).vault, file).split(sep).join('/');
    const wasHuman = groundEnabled() && await readFile(file, 'utf8').then(async (prev) => frontmatter(prev).source === 'human_original' && (await loadHuman(ws)).hasHash(noteRel, textHash(noteBody(prev))), () => false);
    await writeFileAtomic(file, text); // 임시 파일 + rename — 쓰다 끊겨도 반쪽 노트가 남지 않는다
    // 그라운드 — 사용자가 화면에서 고친 사람 원문 노트(머리말 source: human_original)는 새 본문을 사람 원문으로 다시 기록한다(확정 층 유지)
    if (wasHuman && frontmatter(text).source === 'human_original') await recordHuman(ws, noteRel, noteBody(text), 'doc').catch((e) => console.error('[argo] 사람 원문 기록 실패:', e?.message ?? e));
    await updateIndex(ws);
    await appendEvent(ws, { type: 'memory', ok: true, notes: [basename(rel, '.md')], op: 'edit' });
    return Response.json({ ok: true, version: docVersion(text) });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 400); // 주제 노트 아님 등 코드 달린 오류는 화면 언어 문구(F11)
  }
}

/** 주제 노트 삭제 — vault/.trash/로 이동(감사 가능), 인덱스에서 즉시 제거. */
export async function DELETE(req, { params }) {
  try {
    const { ws } = await params;
    const denied = await guardCompany(ws); if (denied) return denied;
    const rel = new URL(req.url).searchParams.get('rel');
    const file = noteFile(ws, rel ?? '');
    const trash = join(paths(ws).vault, '.trash');
    await mkdir(trash, { recursive: true });
    try {
      await rename(file, join(trash, `${Date.now()}-${basename(file)}`));
    } catch (e) {
      // 이미 삭제·이동된 노트 — raw ENOENT는 서버 절대 경로를 UI에 노출한다(GET과 같은 가림).
      // rename만 좁게 감싼다: 이동 성공 후 후속(updateIndex 등) 실패가 "문서 없음 404"로 오보되지 않게.
      if (e?.code === 'ENOENT') return apiError('vault_doc_not_found', await requestLang());
      throw e;
    }
    await updateIndex(ws);
    await appendEvent(ws, { type: 'memory', ok: true, notes: [basename(file, '.md')], op: 'delete' });
    return Response.json({ ok: true });
  } catch (e) {
    return apiErrorFrom(e, await requestLang(), 400);
  }
}
