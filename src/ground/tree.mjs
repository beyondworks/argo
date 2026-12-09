// 그라운드 — 회사 기억 실제 폴더 트리(옵시디언식, 유건 2026-12-09 「옵시디언 볼트랑 똑같이 워크트리 형태로 만들면 돼.」).
// 화면은 폴더를 펼칠 때마다 한 폴더씩 읽는다(볼트가 9천 개 넘어도 첫 화면이 가볍게). md 파일에는 그라운드 층·출처를 단다(눈에 안 보이는 설계 —
// 화면이 표시를 쓸지 말지는 프론트가 정한다). vault 밖·점 항목·심링크 탈출은 막는다.
import { readdir, open, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { paths } from '../workspace.mjs';
import { codedError } from '../coded-error.mjs';
import { readFile } from 'node:fs/promises';
import { frontmatter, docLayer, pathLayer } from './core.mjs';
import { loadHuman, textHash } from './human.mjs';
import { noteBody } from '../memory.mjs';

export const TREE_MAX = 2000;
const HEAD_BYTES = 1024; // 머리말만 읽는다(source·status)

/** rel 정리(순수) — '/' 구분, 앞뒤 '/' 제거. 상위 탈출·점 조각·빈 조각이 있으면 null. */
export function cleanRel(rel) {
  const r = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!r) return '';
  const segs = r.split('/');
  if (segs.some((s) => !s || s === '..' || s === '.' || s.startsWith('.') || s.includes('\u0000'))) return null;
  return segs.join('/');
}

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

async function inside(vault, abs) {
  const [rv, ra] = await Promise.all([realpath(vault), realpath(abs)]);
  return ra === rv || ra.startsWith(rv + sep);
}

async function headLayer(abs, rel, human) {
  let fh, fm = {};
  try {
    fh = await open(abs, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    fm = frontmatter(buf.subarray(0, bytesRead).toString('utf8'));
  } catch { return docLayer(rel, {}); } finally { await fh?.close().catch(() => {}); }
  // 머리말 human_original은 주장 — 본문 해시가 사람 원문 기록과 맞을 때만 확정(검색과 같은 판정, src/ground/human.mjs)
  if (fm.source === 'human_original' && pathLayer(rel).layer !== 'raw') {
    const body = await readFile(abs, 'utf8').then(noteBody, () => '');
    return docLayer(rel, fm, { humanVerified: human.hasHash(rel, textHash(body)) });
  }
  return docLayer(rel, fm);
}

/** 한 폴더 목록. 반환: { dir, entries, truncated }. */
export async function listTree(wsId, dir = '') {
  const d = cleanRel(dir);
  if (d === null) throw codedError('ground_path_invalid', '기억 폴더 밖이거나 쓸 수 없는 경로입니다');
  const vault = paths(wsId).vault;
  const abs = d ? join(vault, d) : vault;
  let st;
  try { st = await stat(abs); } catch { if (!d) return { dir: '', entries: [], truncated: false }; throw codedError('ground_dir_not_found', '폴더를 찾을 수 없습니다'); }
  if (!st.isDirectory()) throw codedError('ground_path_invalid', '기억 폴더 밖이거나 쓸 수 없는 경로입니다');
  if (d && !(await inside(vault, abs))) throw codedError('ground_path_invalid', '기억 폴더 밖이거나 쓸 수 없는 경로입니다');
  const ents = (await readdir(abs, { withFileTypes: true })).filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isFile()));
  ents.sort((a, b) => (a.isDirectory() === b.isDirectory() ? collator.compare(a.name, b.name) : a.isDirectory() ? -1 : 1));
  const truncated = ents.length > TREE_MAX;
  const human = await loadHuman(wsId);
  const entries = [];
  for (const e of ents.slice(0, TREE_MAX)) {
    const rel = d ? `${d}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const count = await readdir(join(abs, e.name)).then((n) => n.filter((x) => !x.startsWith('.')).length, () => 0);
      entries.push({ name: e.name, rel, type: 'dir', count });
      continue;
    }
    let s; try { s = await stat(join(abs, e.name)); } catch { continue; }
    const ext = e.name.includes('.') ? e.name.split('.').pop().toLowerCase() : '';
    const g = ext === 'md' ? await headLayer(join(abs, e.name), rel, human) : null;
    entries.push({ name: e.name, rel, type: 'file', size: s.size, mtimeMs: s.mtimeMs, ext, layer: g?.layer ?? null, source: g?.source ?? null });
  }
  return { dir: d, entries, truncated };
}

/** 파일 하나의 실제 경로(vault 안·심링크 탈출 없음). 없으면 null. */
export async function resolveVaultFile(wsId, rel) {
  const r = cleanRel(rel);
  if (!r) return null;
  const vault = paths(wsId).vault;
  const abs = join(vault, r);
  try {
    if (!(await stat(abs)).isFile()) return null;
    if (!(await inside(vault, abs))) return null;
    return await realpath(abs);
  } catch { return null; }
}
