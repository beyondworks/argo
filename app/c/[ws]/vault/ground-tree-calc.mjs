// 기억 탐색기 트리 계산(순수 함수) — ground-tree.jsx가 쓰고 test/ground-tree.test.mjs가 잠근다.

/** 서버 readDoc(src/hub.mjs)이 소문자 .md만 문서로 연다 — 대문자 .MD는 파일 뷰어로 보내 404를 막는다. */
export const isMd = (name) => String(name ?? '').endsWith('.md');

/** 파일 서빙 경로 — files/·projects/·_imported/는 기존 /files 라우트(구서버 호환 + SAMEORIGIN PDF 프레임 허용), 그 밖은 /ground/file. */
export function vaultFileUrl(ws, rel, inProjects = false) {
  const r = String(rel ?? '');
  const useFiles = inProjects || /^(files|projects|_imported)\//.test(r);
  return useFiles
    ? `/api/companies/${ws}/files?rel=${encodeURIComponent(r)}`
    : `/api/companies/${ws}/ground/file?rel=${encodeURIComponent(r)}`;
}

/** 볼트 최상위의 시스템 폴더만 화면 이름으로 바꿔 보인다(그 아래는 실제 이름 그대로 — 옵시디언과 같다). */
const TOP_LABEL = { notes: 'vault.tree.notes', journal: 'vault.tree.journal', projects: 'vault.tree.projects', conversations: 'vault.tree.conversations', files: 'vault.tree.files', _imported: 'vault.tree.imported' };
export function folderLabel(name, t) {
  const k = TOP_LABEL[name];
  return k && t ? t(k) : name;
}

/** 최상위 시스템 폴더 순서·아이콘 — 직전 기억 트리(노트·산출물·대화·일지)와 같은 순서, 그 뒤 파일·가져온 볼트·그 밖(이름순) */
export const TOP_ORDER = ['notes', 'projects', 'conversations', 'journal', 'files', '_imported'];
export const TOP_ICON = { notes: 'doc', projects: 'folder', conversations: 'pulse', journal: 'clock', files: 'folder', _imported: 'folder' };

/** 폴더 먼저, 그다음 파일. sort = 'mtime'(최근 수정 먼저) | 'name'(가나다). 숨김(.으로 시작)은 뺀다. top = 볼트 최상위(시스템 폴더 순서 먼저) */
export function sortEntries(entries, sort = 'mtime', { top = false } = {}) {
  // 숨김(.)과 볼트 최상위의 시스템 색인(_index.md·동기화 충돌 사본 _index.conflict-*)은 사람이 여는 기억이 아니라 뺀다
  const list = (entries ?? []).filter((e) => e && e.name && !String(e.name).startsWith('.') && !(top && /^_index(\.conflict-.*)?\.md$/i.test(e.name)));
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'ko');
  const rank = (e) => { const n = top ? TOP_ORDER.indexOf(e.name) : -1; return n < 0 ? TOP_ORDER.length : n; };
  const dirs = list.filter((e) => e.type === 'dir').sort((a, b) => rank(a) - rank(b) || byName(a, b));
  const files = list.filter((e) => e.type !== 'dir')
    .sort(sort === 'name' ? byName : (a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) || byName(a, b));
  return [...dirs, ...files];
}

/**
 * 그라운드가 없는 서버용 — 문서 목록(docs·projects의 rel)으로 서버 트리와 같은 모양을 만든다.
 * 반환 { entries } — dir: { name, rel, type:'dir', count, entries }, file: { name, rel, type:'file', size, mtimeMs, ext }
 */
export function buildLocalTree(docs, projects) {
  const root = { entries: [], dirs: new Map() };
  const seen = new Set();
  for (const d of [...(docs ?? []), ...(projects ?? [])]) {
    const rel = String(d?.rel ?? '');
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const parts = rel.split('/').filter(Boolean);
    let node = root, path = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      path = path ? `${path}/${parts[i]}` : parts[i];
      let next = node.dirs.get(parts[i]);
      if (!next) {
        next = { name: parts[i], rel: path, type: 'dir', count: 0, entries: [], dirs: new Map() };
        node.dirs.set(parts[i], next); node.entries.push(next);
      }
      next.count += 1;
      node = next;
    }
    const name = parts[parts.length - 1];
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    node.entries.push({ name, rel, type: 'file', size: d.size ?? null, mtimeMs: d.mtime ?? null, ext });
  }
  const strip = (n) => ({ ...n, dirs: undefined, entries: n.entries.map((e) => (e.type === 'dir' ? strip(e) : e)) });
  return { entries: root.entries.map((e) => (e.type === 'dir' ? strip(e) : e)) };
}

/** 결정 대기열 — 확인할(pending) 개수. 서버가 counts를 주면 그것을, 아니면 목록에서 센다. */
export function pendingCount(res) {
  return decisionCounts(res).pending;
}

/** 결정 대기열 요약({ pending, total }) — pending이 0이어도 이력(total > 0)이 있으면 결정 기록 진입로를 유지한다. */
export function decisionCounts(res) {
  if (!res || res.off) return { pending: 0, total: 0 };
  if (res.counts && typeof res.counts === 'object') {
    const vals = Object.values(res.counts).filter((n) => typeof n === 'number' && Number.isFinite(n));
    const pending = typeof res.counts.pending === 'number' ? res.counts.pending : 0;
    const total = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) : pending;
    return { pending, total };
  }
  const items = res.items ?? [];
  return { pending: items.filter((x) => x?.status === 'pending').length, total: items.length };
}

/** 결정 제안자 표시 이름 — by.name 우선, 없으면 회사 에이전트 목록(agents)에서 slug로 찾고, 그래도 없으면 slug·'—'. */
export function decisionAuthor(by, agents = []) {
  if (by?.name) return String(by.name);
  const slug = by?.slug ? String(by.slug) : '';
  if (slug) {
    const found = (agents ?? []).find((a) => a?.slug === slug);
    if (found?.name) return String(found.name);
    return slug;
  }
  return '—';
}

/** 근거 원문 시각(epoch ms 또는 ISO/YYYY-MM-DD 문자열) → 'YYYY-MM-DD'. 알 수 없으면 빈 문자열. */
export function fmtSaidAt(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10);
}

/** replaces(객체 { what } 또는 결정 id 문자열) → 바뀔 문장. id만 있고 목록에 없으면 ''(내부 id를 화면에 내보내지 않는다). replaces가 없으면 null. */
export function decisionReplacesText(replaces, items = []) {
  if (!replaces) return null;
  if (typeof replaces === 'object') return replaces.what ? String(replaces.what) : '';
  const id = String(replaces);
  const found = (items ?? []).find((x) => x?.id === id);
  return found?.what ? String(found.what) : '';
}
