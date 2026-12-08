// 아티팩트 목록 — 회사 vault의 파일 산출물(사람이 올린 첨부 + 에이전트가 만든 파일)을 한 화면에 모은다
// (유건 2026-12-08 「Aimee 참고해서 '아티팩트' 새로 만들어줘.」). 화면은 열 때 한 번 부른다(폴링 없음).
//
// 범위: vault/files/(첨부)·vault/projects/(산출물)만. 열 때는 기존 files 라우트(/api/companies/{ws}/files?rel=)를 그대로 쓰므로,
// 목록에 넣는 rel은 그 라우트가 여는 것만 고른다(listableRel). journal/·notes/·conversations/는 기억 화면 몫이라 처음부터 훑지 않는다.
// _imported/(옵시디언 가져오기 보고서·미분류 보관)도 넣지 않는다.
//
// 폴더·휴지통은 **덧씌운 표지**(overlay)다 — 원본 파일을 옮기거나 지우지 않는다(에이전트가 아는 경로가 깨지지 않게, 팀장 결정).
// 표지 파일은 회사 루트 artifact-tags.json 하나다. 다른 회사 상태(approvals.json·routines.json·스레드의 title·pinned)처럼
// 기기 사이에 동기화된다 — 한 기기에서 만든 폴더·휴지통이 다른 기기 화면에도 같게 보여야 해서다(sync.mjs EXCLUDE 밖, 시험이 잠근다).
import { readdir, readFile, lstat, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { paths, getDeviceId } from './workspace.mjs';
import { withLock } from './mutex.mjs';
import { writeJsonAtomic } from './jsonstore.mjs';
import { isSecretNameRel } from './secretbox.mjs';
import { listAgents } from './hub.mjs';
import { sanitizeFileSlug, isReservedSlug, ROOM_FILE_SLUG } from './slug.mjs';

export const ARTIFACT_ROOTS = ['files', 'projects'];
export const TAGS_FILE = 'artifact-tags.json';

// 개발 산출물 디렉터리 — sync.mjs DEV_ARTIFACT_SEGS와 같은 목록(시험이 같음을 잠근다). sync.mjs는 Supabase 클라이언트까지 끌고 와 여기서 임포트하지 않는다.
// 에이전트가 projects/ 안에 코드 프로젝트를 만들면 node_modules 수만 개가 아티팩트로 쏟아진다.
const DEV_SEGS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.turbo',
  '.cache', '.parcel-cache', '.pytest_cache', '.mypy_cache', '.playwright-mcp', 'DerivedData',
]);
export const isDevSeg = (name) => DEV_SEGS.has(name) || name.startsWith('chrome_profile');

/** 종류 — 화면(app/c/[ws]/artifacts/model.mjs)과 같은 표. 서버가 주면 화면은 그대로 쓴다. */
const EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'avif', 'bmp'],
  video: ['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
  pdf: ['pdf'],
  doc: ['md', 'txt', 'doc', 'docx', 'rtf', 'hwp', 'hwpx', 'pages', 'ppt', 'pptx', 'key'],
  code: ['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'html', 'css', 'go', 'rs', 'java', 'rb', 'swift', 'sql'],
  data: ['csv', 'tsv', 'json', 'xlsx', 'xls', 'numbers', 'yaml', 'yml', 'xml', 'parquet'],
  archive: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar'],
};
const KIND_BY_EXT = new Map(Object.entries(EXT).flatMap(([k, xs]) => xs.map((x) => [x, k])));
export const extOf = (name) => { const m = /\.([a-z0-9]+)$/i.exec(String(name ?? '')); return m ? m[1].toLowerCase() : ''; };
export const kindOf = (name) => KIND_BY_EXT.get(extOf(name)) ?? 'other';

/** 목록에 넣을 수 있는 rel인가(순수 문자열 판정) — 걸음(walk)과 표지 쓰기 검사가 같은 술어를 쓴다.
    ① files/·projects/ 아래 ② 빈 칸·`.`·`..` 조각·백슬래시·제어 문자 없음, 문자열에 `..` 없음(files 라우트가 `..`를 담은 rel을 400으로 거절한다 —
    `보고서..pdf` 같은 이름은 열 수 없으므로 목록에도 넣지 않는다) ③ 숨김 조각(.으로 시작) 없음 ④ 개발 산출물 디렉터리 없음
    ⑤ 자격 파일 이름(.env*·*.pem·*.key·id_rsa·credentials.json… — secretbox.mjs isSecretNameRel) 아님 ⑥ 에이전트 작업 임시 파일(_tmp_*·_build_tmp.*) 아님
    ⑦ 팀 방 턴 임시 칸(files/msgr2-turn/ — 조직 방 첨부, 턴이 끝나면 지워지고 동기화도 안 된다) 아님. */
export function listableRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 1024) return false;
  if (rel.includes('\\') || rel.includes('..') || /[\u0000-\u001f\u007f]/.test(rel)) return false;
  const parts = rel.split('/');
  if (parts.length < 2 || !ARTIFACT_ROOTS.includes(parts[0])) return false;
  if (parts.some((p) => p === '' || p === '.' || p.startsWith('.'))) return false;
  if (parts.some(isDevSeg)) return false;
  if (parts[0] === 'files' && parts[1] === 'msgr2-turn') return false;
  const base = parts[parts.length - 1];
  if (base.startsWith('_tmp_') || base.startsWith('_build_tmp.')) return false;
  if (isSecretNameRel(rel)) return false;
  return true;
}

/* ─── vault 걸음 ─── 심링크는 따라가지 않는다(dirent 판정 — 링크 자체). 구역 폴더(files/·projects/)가 심링크여도 들어가지 않는다.
   readdir로 폴더를 본 뒤 들어가기 직전에 lstat으로 다시 본다(그 사이 링크로 바뀐 폴더를 따라가지 않게 — 검수 LOW-1). 파일 크기·시각도 lstat.
   SCAN_MAX개를 넘으면 걸음을 멈추고 truncated를 단다(요청 하나가 몇 초씩 막히지 않게 — 검수 LOW-2). */
export const SCAN_MAX = 50_000;
async function walkRoots(vault) {
  const out = [];
  let truncated = false;
  async function walk(abs, rel) {
    let entries;
    try { entries = await readdir(abs, { withFileTypes: true }); } catch { return; } // 없는 구역·경합 삭제
    for (const e of entries) {
      if (out.length >= SCAN_MAX) { truncated = true; return; }
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (isDevSeg(e.name)) continue;
        const sub = join(abs, e.name);
        try { if (!(await lstat(sub)).isDirectory()) continue; } catch { continue; }
        await walk(sub, r);
        continue;
      }
      if (e.isFile() && listableRel(r)) out.push({ rel: r, abs: join(abs, e.name) });
    }
  }
  for (const root of ARTIFACT_ROOTS) {
    const abs = join(vault, root);
    try { if (!(await lstat(abs)).isDirectory()) continue; } catch { continue; } // 심링크 구역은 lstat이 링크라 isDirectory=false
    await walk(abs, root);
  }
  return { found: out, truncated };
}

/* ─── 대화에서 출처 찾기 ───
   사용자 첨부는 user 줄의 attachments[].rel(files/…), 에이전트 산출물은 crew 줄의 artifacts[](rel) — thread.mjs appendTurn이 남긴다.
   활성 스레드 chats/<slug>.json과 보관 대화 chats/.archive/<slug>-<ts>.json을 읽는다. 삭제한 대화(.trash)는 출처로 쓰지 않는다.
   파일 내용이 그대로면 다시 파싱하지 않는다(캐시 키 mtime:size:ino). */
const threadCache = (globalThis.__argoArtifactThreadCache ??= new Map()); // abs → { key, refs }
const gist = (t) => {
  const first = (t.messages ?? []).find((m) => m?.who === 'user' && !m.shared && !m.via); // 대화 레일 gist와 같은 규칙(thread.mjs listArchivedSessions)
  return String(first?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 42);
};
function refsOf(t) {
  const title = (typeof t?.title === 'string' && t.title.trim()) || gist(t ?? {}) || null;
  const refs = [];
  for (const m of t?.messages ?? []) {
    const ts = Number(m?.ts) || 0;
    if (m?.who === 'user' && Array.isArray(m.attachments)) {
      for (const a of m.attachments) if (typeof a?.rel === 'string') refs.push({ rel: a.rel, source: 'upload', ts });
    } else if (typeof m?.who === 'string' && Array.isArray(m.artifacts)) {
      // 1:1 대화는 who:'crew'(그 대화의 크루), 회의실(chats/room-main.json)은 who가 말한 크루 slug다
      const by = m.who === 'crew' ? null : m.who;
      for (const r of m.artifacts) if (typeof r === 'string') refs.push({ rel: r, source: 'made', ts, ...(by ? { by } : {}) });
    }
  }
  return { title, refs };
}
async function threadRefs(file) {
  let st; try { st = await stat(file); } catch { return null; }
  const key = `${st.mtimeMs}:${st.size}:${st.ino}`;
  const hit = threadCache.get(file);
  if (hit?.key === key) return hit.refs;
  let refs = null;
  try { refs = refsOf(JSON.parse(await readFile(file, 'utf8'))); } catch { /* 깨진 대화는 출처 없이 */ }
  threadCache.set(file, { key, refs });
  return refs;
}
/** rel → { source, slug, threadTitle } — 같은 rel이 여러 대화에 있으면 첨부 판정 > 크루를 아는 줄 > 가장 최근 줄 순서로 고른다. */
const rank = (x) => (x.source === 'upload' ? 2 : 0) + (x.slug ? 1 : 0);
async function attributionMap(wsId) {
  const chats = paths(wsId).chats;
  const files = [];
  try {
    for (const n of await readdir(chats)) {
      if (n.startsWith('.') || !n.endsWith('.json') || n.includes('.conflict-') || n.endsWith('.status.json')) continue; // 충돌 사본·턴 상태 파일은 대화가 아니다
      files.push({ file: join(chats, n), slug: n.slice(0, -5) });
    }
  } catch { /* 대화 없음 */ }
  try {
    for (const n of await readdir(join(chats, '.archive'))) {
      if (n.includes('.conflict-')) continue;
      if (/^_room-\d+\.json$/.test(n)) { files.push({ file: join(chats, '.archive', n), slug: ROOM_FILE_SLUG }); continue; } // 지난 회의(room.mjs MEETING_RE) — 회의실 규칙
      const m = /^(.+)-\d+\.json$/.exec(n);
      if (m) files.push({ file: join(chats, '.archive', n), slug: m[1] });
    }
  } catch { /* 보관 없음 */ }
  const seen = new Set(files.map((f) => f.file));
  for (const k of threadCache.keys()) if (k.startsWith(chats + sep) && !seen.has(k)) threadCache.delete(k); // 지운·옮긴 대화는 캐시에서도(hub.mjs listDocs와 같은 방식)
  const map = new Map();
  for (let i = 0; i < files.length; i += 32) {
    const got = await Promise.all(files.slice(i, i + 32).map(async (f) => ({ ...f, r: await threadRefs(f.file) })));
    for (const { slug, r } of got) {
      if (!r || sanitizeFileSlug(slug) !== slug) continue;
      const room = isReservedSlug(slug); // 회의실 — 첨부는 누구에게 준 것인지 모르고, 산출물은 줄의 who가 만든 크루다
      for (const ref of r.refs) {
        const who = room ? (ref.by && sanitizeFileSlug(ref.by) === ref.by && !isReservedSlug(ref.by) ? ref.by : null) : slug;
        const cand = { source: ref.source, slug: who, threadTitle: room ? null : r.title, ts: ref.ts };
        const prev = map.get(ref.rel);
        if (!prev || rank(cand) > rank(prev) || (rank(cand) === rank(prev) && cand.ts > prev.ts)) map.set(ref.rel, cand);
      }
    }
  }
  return map;
}

/* ─── 표지(overlay) ─── { v:1, folders:[{ name, createdAt }], tags:{ [rel]: { folder?, hidden?, dev } } }
   dev = 그 표지를 마지막으로 바꾼 기기. 늦은 정리는 자기 기기가 단 표지만 한다(아래 tagArtifacts). */
const tagsPath = (wsId) => join(paths(wsId).root, TAGS_FILE);
const lockKey = (wsId) => `artifact-tags:${wsId}`;
function cleanTags(raw) {
  const folders = Array.isArray(raw?.folders) ? raw.folders.filter((f) => typeof f?.name === 'string' && validFolderName(f.name)).map((f) => ({ name: f.name, createdAt: Number(f.createdAt) || 0 })) : [];
  const tags = {};
  if (raw?.tags && typeof raw.tags === 'object') {
    for (const [rel, v] of Object.entries(raw.tags)) {
      if (!listableRel(rel) || !v || typeof v !== 'object') continue;
      const t = {};
      if (typeof v.folder === 'string' && folders.some((f) => f.name === v.folder)) t.folder = v.folder;
      if (v.hidden === true) t.hidden = true;
      if ((t.folder || t.hidden) && typeof v.dev === 'string' && v.dev) t.dev = v.dev;
      if (t.folder || t.hidden) tags[rel] = t;
    }
  }
  return { v: 1, folders, tags };
}
/** 읽기 전용(목록) — 못 읽거나 깨졌으면 빈 표지로 보인다. 파일을 옮기거나 고치지 않는다(동기화가 정상본으로 되돌릴 수 있게). */
export async function readTags(wsId) {
  try { return cleanTags(JSON.parse(await readFile(tagsPath(wsId), 'utf8'))); } catch { return cleanTags(null); }
}
/** 쓰기용 — 파일이 없을 때만 빈 표지다. 권한·입출력 오류·깨진 내용이면 멈춘다(빈 값에 한 줄 더해 덮으면 폴더·표지 전부가 사라지고
    그 판이 다른 기기로 올라간다 — 검수 HIGH-1 재현). 깨진 파일은 그대로 둔다. */
async function readTagsForWrite(wsId) {
  let raw;
  try { raw = await readFile(tagsPath(wsId), 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return cleanTags(null); throw e; }
  return cleanTags(JSON.parse(raw)); // 깨졌으면 SyntaxError → artifact_failed
}

const FOLDER_MAX = 60;
export const FOLDERS_LIMIT = 200;
/** 폴더 이름 — NFC 정리 뒤 1~60자, `/`·`\`·제어 문자 없음, `.`·`..` 아님. */
export function normFolderName(name) {
  if (typeof name !== 'string') return null;
  const n = name.normalize('NFC').replace(/\s+/g, ' ').trim();
  return validFolderName(n) ? n : null;
}
function validFolderName(n) {
  return typeof n === 'string' && n.length >= 1 && n.length <= FOLDER_MAX && !/[/\\\u0000-\u001f\u007f]/.test(n) && n !== '.' && n !== '..';
}
const codedError = (code) => Object.assign(new Error(code), { errorCode: code });

/** 폴더 만들기 — 같은 이름(대소문자 무시)이 있으면 새로 만들지 않고 그것을 돌려준다(되풀이해도 같은 결과). */
export async function createArtifactFolder(wsId, name) {
  const n = normFolderName(name);
  if (!n) throw codedError('artifact_folder_name_invalid');
  return withLock(lockKey(wsId), async () => {
    const cur = await readTagsForWrite(wsId);
    const same = cur.folders.find((f) => f.name.toLowerCase() === n.toLowerCase());
    if (same) return { folder: same, created: false, folders: cur.folders };
    if (cur.folders.length >= FOLDERS_LIMIT) throw codedError('artifact_folder_limit');
    const folder = { name: n, createdAt: Date.now() };
    const next = { ...cur, folders: [...cur.folders, folder] };
    await writeJsonAtomic(tagsPath(wsId), next);
    return { folder, created: true, folders: next.folders };
  }, { file: tagsPath(wsId) });
}

/** 지금 vault에 열 수 있는 실제 파일인가 — 경로 조각마다 lstat(심링크 거부) + realpath가 vault 안.
    'ok' = 있다 · 'missing' = 없다(ENOENT·ENOTDIR — 이 기기에서 지워졌거나 옮겨졌다) · 'bad' = 목록 밖·링크·폴더·그 밖의 오류. */
export async function artifactState(vault, rel) {
  if (!listableRel(rel)) return 'bad';
  try {
    let abs = vault;
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      abs = join(abs, parts[i]);
      const st = await lstat(abs);
      if (st.isSymbolicLink()) return 'bad';
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return 'bad';
    }
    return (await realpath(abs)).startsWith((await realpath(vault)) + sep) ? 'ok' : 'bad';
  } catch (e) { return e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'missing' : 'bad'; }
}
export const artifactExists = async (vault, rel) => (await artifactState(vault, rel)) === 'ok';

export const PATCH_RELS_MAX = 500;
/** 표지 바꾸기 — rels를 폴더에 넣거나(folder: 이름) 빼고(folder: null), 휴지통에 넣거나(hidden: true) 되살린다(hidden: false).
    지금 없는 파일·목록 밖 rel은 무시하고 ignored로 돌려준다(화면이 오래된 목록으로 보내도 나머지는 처리한다).
    쓰는 김에 이미 사라진 파일의 표지를 정리한다(주기 작업 없음). 단 **이 기기가 단 표지**이고 파일이 ENOENT일 때만이다 —
    다른 기기가 단 표지의 파일은 이 기기에 아직 안 왔거나(새 기기·키 없는 주기) 50MB 넘어 동기화되지 않는 것일 수 있어,
    여기서 지우면 그 기기 화면에서도 사라진다(검수 MEDIUM-2). 원본 파일은 읽지도 쓰지도 않는다. */
export async function tagArtifacts(wsId, { rels, folder, hidden } = {}) {
  if (!Array.isArray(rels) || rels.length === 0 || rels.length > PATCH_RELS_MAX || rels.some((r) => typeof r !== 'string')) throw codedError('artifact_patch_invalid');
  const hasFolder = folder !== undefined; const hasHidden = hidden !== undefined;
  if (!hasFolder && !hasHidden) throw codedError('artifact_patch_invalid');
  if (hasFolder && folder !== null && typeof folder !== 'string') throw codedError('artifact_patch_invalid');
  if (hasHidden && typeof hidden !== 'boolean') throw codedError('artifact_patch_invalid');
  const vault = paths(wsId).vault;
  const me = await getDeviceId().catch(() => null);
  return withLock(lockKey(wsId), async () => {
    const cur = await readTagsForWrite(wsId);
    let target = null;
    if (hasFolder && folder !== null) {
      const n = normFolderName(folder);
      target = n && cur.folders.find((f) => f.name.toLowerCase() === n.toLowerCase());
      if (!target) throw codedError('artifact_folder_unknown');
    }
    const tags = { ...cur.tags };
    // 늦은 정리 — 지금 없는 파일의 표지는 버린다(되살아나면 표지 없이 다시 보인다)
    if (me) for (const [rel, t] of Object.entries(tags)) if (t.dev === me && (await artifactState(vault, rel)) === 'missing') delete tags[rel];
    const updated = []; const ignored = [];
    for (const rel of [...new Set(rels)]) {
      if (!(await artifactExists(vault, rel))) { ignored.push(rel); continue; }
      const prev = tags[rel] ?? {};
      const t = { ...prev };
      if (hasFolder) { if (target) t.folder = target.name; else delete t.folder; }
      if (hasHidden) { if (hidden) t.hidden = true; else delete t.hidden; }
      const changed = t.folder !== prev.folder || t.hidden !== prev.hidden;
      if (changed && me) t.dev = me; // 바뀐 표지만 이 기기 것으로 — 같은 요청을 되풀이하면 아무것도 안 바뀐다
      if (t.folder || t.hidden) tags[rel] = t; else delete tags[rel];
      updated.push(rel);
    }
    const next = { v: 1, folders: cur.folders, tags };
    if (JSON.stringify(next) !== JSON.stringify(cur)) await writeJsonAtomic(tagsPath(wsId), next); // 바뀐 것이 없으면 쓰지 않는다(동기화 요청도 없다)
    return { updated, ignored };
  }, { file: tagsPath(wsId) });
}

/* ─── 목록 ─── 정렬: mtime 내림차순, 같으면 rel 오름차순. 커서 = 마지막 항목의 (mtime, rel) — 사이에 파일이 늘거나 줄어도 건너뛰거나 겹치지 않는다. */
export const LIST_LIMIT_DEFAULT = 1000;
export const LIST_LIMIT_MAX = 5000;
export const encodeCursor = (it) => Buffer.from(JSON.stringify([it.mtime, it.rel]), 'utf8').toString('base64url');
export function decodeCursor(s) {
  if (s == null || s === '') return null;
  try {
    const [mtime, rel] = JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8'));
    if (typeof mtime === 'number' && Number.isFinite(mtime) && typeof rel === 'string') return { mtime, rel };
  } catch { /* 아래 */ }
  throw codedError('artifact_cursor_invalid');
}
const order = (a, b) => b.mtime - a.mtime || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

export async function listArtifacts(wsId, { limit = LIST_LIMIT_DEFAULT, cursor = null } = {}) {
  const lim = Math.min(Math.max(1, Math.floor(Number(limit) || LIST_LIMIT_DEFAULT)), LIST_LIMIT_MAX);
  const after = decodeCursor(cursor);
  const vault = paths(wsId).vault;
  const [{ found, truncated }, attrib, tags, agents] = await Promise.all([
    walkRoots(vault), attributionMap(wsId), readTags(wsId), listAgents(wsId).catch(() => []),
  ]);
  const teamOf = new Map(agents.map((a) => [a.slug, a.team || '']));
  const items = [];
  for (let i = 0; i < found.length; i += 64) {
    const got = await Promise.all(found.slice(i, i + 64).map(async (f) => { try { return { f, st: await lstat(f.abs) }; } catch { return null; } }));
    for (const g of got) {
      if (!g || !g.st.isFile()) continue;
      const { rel } = g.f;
      const name = rel.split('/').pop();
      const a = attrib.get(rel);
      const source = a?.source ?? (rel.startsWith('files/') ? 'upload' : 'made');
      const it = { rel, name, ext: extOf(name), kind: kindOf(name), size: g.st.size, mtime: Math.floor(g.st.mtimeMs), source };
      if (a?.slug) { it.slug = a.slug; const team = teamOf.get(a.slug); if (team) it.team = team; }
      if (a?.threadTitle) it.threadTitle = a.threadTitle;
      const tg = tags.tags[rel];
      if (tg?.folder) it.folder = tg.folder;
      if (tg?.hidden) it.hidden = true;
      items.push(it);
    }
  }
  items.sort(order);
  const start = after ? items.findIndex((it) => order(it, after) > 0) : 0;
  const page = start < 0 ? [] : items.slice(start, start + lim);
  const more = start >= 0 && start + lim < items.length;
  return { items: page, folders: tags.folders, total: items.length, ...(more ? { next: encodeCursor(page[page.length - 1]) } : {}), ...(truncated ? { truncated: true } : {}) };
}
