// 아티팩트 목록의 순수 규칙(유건 2026-12-08 「Aimee 참고해서 '아티팩트' 새로 만들어줘」) — 종류 판정·거르기·찾기.
// 화면(page.jsx)과 왼쪽 패널(artifacts-side.jsx)이 같이 쓰고, 시험이 직접 부른다.

/** 종류 — 에이미 아티팩트의 왼쪽 「종류」 목록과 같은 순서 */
export const KINDS = ['image', 'video', 'audio', 'pdf', 'doc', 'code', 'data', 'archive', 'other'];
export const KIND_ICON = { all: 'grid', image: 'image', video: 'video', audio: 'music', pdf: 'pdf', doc: 'doc', code: 'code', data: 'database', archive: 'archive', other: 'help' };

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

export const extOf = (name = '') => { const m = /\.([a-z0-9]+)$/i.exec(name); return m ? m[1].toLowerCase() : ''; };

/** 서버가 kind를 주면 그대로, 없으면 확장자로 */
export function kindOf(item) {
  if (item?.kind && KINDS.includes(item.kind)) return item.kind;
  const ext = item?.ext ? String(item.ext).toLowerCase() : extOf(item?.name ?? item?.rel ?? '');
  for (const k of KINDS) if (EXT[k]?.includes(ext)) return k;
  return 'other';
}

/** 기간 — 일 수(전체 = 0) */
export const PERIODS = [0, 7, 30, 90];

/** 주소 인자 → 거르기 값. 모르는 값은 버린다(기본 = 모두) */
export function readFilter(sp) {
  const get = (k) => (typeof sp?.get === 'function' ? sp.get(k) : sp?.[k]) ?? '';
  const kind = get('kind'); const src = get('src'); const period = Number(get('period'));
  return {
    kind: KINDS.includes(kind) ? kind : '',
    src: src === 'upload' || src === 'made' ? src : '',
    team: get('team'),
    agent: get('agent'),
    period: PERIODS.includes(period) ? period : 0,
  };
}

/** 거르기 + 찾기(이름·출처 에이전트·대화 제목). 새것이 먼저 */
export function applyFilter(items, f, { q = '', agents = [], now = Date.now() } = {}) {
  const teamOf = (slug) => agents.find((a) => a.slug === slug)?.team ?? '';
  const nameOf = (slug) => agents.find((a) => a.slug === slug)?.name ?? '';
  const needle = q.trim().toLowerCase();
  return (items ?? [])
    .filter((it) => !f.kind || kindOf(it) === f.kind)
    .filter((it) => !f.src || it.source === f.src)
    .filter((it) => !f.agent || it.slug === f.agent)
    .filter((it) => !f.team || (it.team ?? teamOf(it.slug)) === f.team)
    .filter((it) => !f.period || now - Number(it.mtime ?? 0) <= f.period * 86_400_000)
    .filter((it) => !needle || [it.name, nameOf(it.slug), it.threadTitle].some((s) => String(s ?? '').toLowerCase().includes(needle)))
    .sort((a, b) => Number(b.mtime ?? 0) - Number(a.mtime ?? 0));
}

export const fileUrl = (ws, rel, download = false) => `/api/companies/${ws}/files?rel=${encodeURIComponent(rel)}${download ? '&download=1' : ''}`;
export const fmtSize = (n) => (!Number.isFinite(n) ? '' : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
