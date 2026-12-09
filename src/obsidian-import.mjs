// 옵시디언 볼트 임포트 — 외부 볼트를 원래 폴더 구조 그대로 vault/<볼트명>/ 아래로 복사한다(2026-12-09 그라운드 재설계,
// 유건 「옵시디언 볼트랑 똑같이 워크트리 형태로 만들면 돼. 눈에 안 보이는 그라운드 설계만 그 안에 들어가 있으면 됨.」).
// 가져온 문서는 그라운드 후보 층(출처 external — src/ground/core.mjs pathLayer). 옛 방식(notes·journal·files로 평탄화)은 이 판에서 쓰지 않는다.
// 옛 설계 문서: docs/obsidian-import-design.md(평탄화 규칙은 이 변경으로 대체됨).
//
// 불변 원칙:
//  - 원본 볼트는 읽기 전용 — 소스에 단 1바이트도 쓰지 않는다(임포트 = 복사).
//  - 기존 회사 데이터를 덮지 않는다 — 대상 충돌은 폴더 접두 → 접미 번호로 분리(기억 유실 금지).
//  - 증류 불가는 버리지 않는다 — vault/_imported/unsorted/에 보존하고 건별 이유를 리포트에 싣는다.
//  - 러너 없이 완결 — 규칙 기반만으로 끝난다(LLM 증류는 Phase 2).
//  - 서버 한국어 하드코딩 금지(K7 계열) — 오류·이유는 코드로, UI가 i18n 매핑.
//    리포트 md 파일만 회사 언어(company.json lang)를 따른다(크루 기억 노트와 같은 규약).
//  - 들여오는 방향의 시크릿 계약(분리 검수 CRITICAL-1/HIGH-1 2026-07-28): 임포트는 읽은 것을
//    회사 vault(동기화·크루 열람·내보내기 대상)로 싣는 행위다. export가 "자격을 내보내지 않는다"면
//    임포트는 "자격을 들여오지 않는다"가 대칭 계약이다 — ① 소스가 Argo 데이터 루트(WS_ROOT·~/.argo)를
//    포함하는 조상이면 거부(타 회사 통째 흡입 차단 — workroots의 조상 허용 예외를 상속하지 않는다),
//    ② Argo 제어파일 basename(connections.json 등)은 어느 볼트에서든 복사하지 않는다.
//
// 규모(관문 0.5): 사용자 1회성 액션 — 상시 타이머 없음. 비용은 볼트 크기에 선형(복사 1회 +
// 이후 동기화 1회 업로드). 상한: 파일 10,000·합계 2GB — 수치 근거는 임포트 자체가 아니라
// **임포트 이후의 상시 비용**이다: listDocs(hub.mjs)가 notes·journal 전 파일을 매 화면 로드마다
// 훑는다(분리 검수 HIGH-2). 2026-09-15 listDocs에 mtime 캐시가 들어가 반복 로드는 stat만 하므로
// 2,000(유건 볼트 2,343건에 막힘)에서 10,000으로 올렸다. 남은 비용은 첫 로드 전수 읽기(1만 건 ≈ 1.5초)와
// 데크에 내려가는 문서 메타 JSON(1만 건 ≈ 수 MB) — 그 위로는 데크 쪽 페이지네이션이 먼저다.
import { readdir, readFile, copyFile, mkdir, stat, utimes, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, basename, dirname, sep } from 'node:path';
import { homedir } from 'node:os';
import { paths, loadCompany, WS_ROOT } from './workspace.mjs';
import { validateWorkRoot } from './workroots.mjs';
import { updateIndex } from './memory.mjs';
import { writeJsonAtomic, readJsonLenient } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { insideFold, fold } from './pathcase.mjs';

const err = (code, msg) => Object.assign(new Error(msg), { code });

export const MAX_FILE_BYTES = 200 * 1024 * 1024;      // 단일 파일 상한 — 초과는 복사 없이 리포트(원본은 볼트에 그대로)
export const MAX_COUNT = 50_000;                       // 총 파일 수 상한 — 트리 배치(2026-12-09)는 listDocs가 훑는 notes·journal에 넣지 않아 옛 근거(아래 주석)가 사라졌다. 남은 비용은 기억 검색 색인 첫 구축(바뀐 파일만 다시 읽는다)과 첫 동기화 업로드다
export const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 총 용량 상한 — 동기화 1회 업로드 비용

// Argo files/ 서빙(files/route.js MIME)과 옵시디언 통용 첨부의 교집합 위주 — 여기 없으면 미분류로
// 정직하게 보낸다(조용히 버리지 않는다).
const ATTACH_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'pdf', 'mp3', 'wav', 'm4a', 'mp4', 'mov', 'zip', 'pptx', 'docx', 'xlsx', 'csv', 'txt', 'json', 'html']);
const IMG_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
const DAILY_RE = /^(\d{4}-\d{2}-\d{2})(.*)\.md$/i;     // 옵시디언 Daily Notes 기본 형식(+ 뒤 수식어 허용)
const TEMPLATE_SEG = /^_?templates?$|^템플릿$/i;
// Argo 제어파일 — 어느 소스에서든 들여오지 않는다(회사 흡입·오조작 대비 심층 방어, 검수 HIGH-1).
// 직속 도트파일(.secrets.json 등)은 도트 규칙이 이미 걸러 별도 등재 불요.
const SENSITIVE_BASE = new Set(['connections.json', 'mcp.json', 'company.json', 'capabilities.json']);

/** 경로 조각 정리 — 위키링크 문법 문자·경로 위험 문자 제거, 공백→'-'. 케이스·한글은 보존.
    (export: 회귀 테스트용) */
export function sanitizeSegment(name) {
  const s = String(name)
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 80);
  return s || 'untitled';
}

/** 분류 규칙(순수) — rel = 소스 볼트 기준 '/' 상대경로. 설계 문서의 표와 1:1.
    빈 md 판정은 내용을 읽는 시점(플랜 단계)에 별도로 한다. (export: 회귀 테스트용) */
export function classifyVaultEntry(rel, size = 0) {
  const segs = rel.split('/');
  const base = segs[segs.length - 1];
  if (segs.some((s) => s.startsWith('.'))) return { dest: 'skip', reason: 'config' };
  if (SENSITIVE_BASE.has(base)) return { dest: 'skip', reason: 'sensitive' }; // 복사 안 함 — 원본은 소스에 그대로
  if (segs.slice(0, -1).some((s) => TEMPLATE_SEG.test(s))) return { dest: 'unsorted', reason: 'template' };
  if (size > MAX_FILE_BYTES) return { dest: 'skip', reason: 'too-large' };
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  if (ext === 'md') return DAILY_RE.test(base) ? { dest: 'journal', reason: null } : { dest: 'notes', reason: null };
  if (ATTACH_EXT.has(ext)) return { dest: 'files', reason: null };
  return { dest: 'unsorted', reason: 'unknown-type' };
}

/** 위키링크 재작성(순수) — 임포트되는 md에만 적용. noteMap: 소문자 타깃 키 → 새 rel(확장자 없음).
    attMap: 소문자 첨부 키 → files/ 상대 rel(확장자 포함). 맵에 없는 타깃은 원문 그대로 보존.
    #섹션·|별칭은 Argo 렌더러(ui.jsx Markdown → rel.md 열기)가 지원하지 않아 남기면 링크가 죽는다 —
    기능 보존이 표기 보존보다 우선(설계 문서 근거). (export: 회귀 테스트용) */
export function rewriteLinks(content, { noteMap, attMap, wsId }) {
  return content.replace(/(!?)\[\[([^\][]+)\]\]/g, (whole, bang, inner) => {
    const target = inner.split('|')[0].split('#')[0].trim();
    if (!target) return whole;
    const keyFull = target.toLowerCase().replace(/\.md$/i, '');
    const keyBase = keyFull.split('/').pop();
    const note = noteMap.get(keyFull) ?? noteMap.get(keyBase);
    if (note) return `[[${note}]]`;
    // 첨부 임베드/링크 — files 서빙 URL로. 이미지는 인라인 렌더(Markdown 이미지 필터가 동일출처 '/'만 허용).
    const attKeyFull = target.toLowerCase();
    const att = attMap.get(attKeyFull) ?? attMap.get(attKeyFull.split('/').pop());
    if (att) {
      // 괄호는 md 링크 문법을 깬다 — encodeURIComponent가 ()를 안 바꾸므로 직접 인코딩(검수 LOW-1)
      const route = /^(files|projects|_imported)\//.test(att) ? 'files' : 'ground/file'; // 트리 배치 첨부는 기억 트리 파일 경로로(files 라우트는 files·projects·_imported만 연다)
      const url = `/api/companies/${wsId}/${route}?rel=${encodeURIComponent(att).replace(/\(/g, '%28').replace(/\)/g, '%29')}`;
      const label = basename(target).replace(/[[\]()]/g, ' ').trim();
      const ext = att.split('.').pop().toLowerCase();
      // svg는 그림으로 박지 않는다 — 기억 트리 파일 경로는 svg를 페이지·그림으로 내리지 않는다(스크립트가 든 svg, 검수 낮음-12). 링크로 열어 내려받는다
      return bang && IMG_EXT.has(ext) && !(route === 'ground/file' && ext === 'svg') ? `![${label}](${url})` : `[${label}](${url})`;
    }
    return whole; // 미임포트·외부 타깃 — 임의 추측 재작성 금지
  });
}

/* ── 진행 상태 — 직속 도트파일 + '.status.json' 접미: sync EXCLUDE의 상태 파일 규칙
   (sync.mjs: base.endsWith('.status.json'))과 export의 직속 도트 제외에 둘 다 걸린다.
   (첫 이름 '.import-status.json'은 접미 불일치로 동기화를 탔다 — 분리 검수 MED-2 실측) */
const statusFile = (wsId) => join(paths(wsId).root, '.import.status.json');

export async function readImportStatus(wsId) {
  return readJsonLenient(statusFile(wsId), { phase: 'idle' });
}

async function writeStatus(wsId, status) {
  await writeJsonAtomic(statusFile(wsId), { ...status, at: new Date().toISOString() }).catch(() => {});
}

/* ── 재실행 대장(manifest) — 소스 파일 → 배치된 타깃. 같은 볼트를 다시 가져오면 변화분만 추가되고
   (미변경 = already-imported), 링크 맵은 기존 타깃을 재사용한다. 소스가 바뀐 파일은 덮지 않고
   새 사본(접미 번호)으로 들어간다 — 기억 유실 금지.
   알려진 한계(검수 MED-6, 문서화 유보): 키가 소스 절대경로라 볼트를 옮기거나 다른 기기에서
   같은 볼트를 가져오면 새 소스로 취급된다(중복 사본 — 유실은 아님). 볼트 지문 키는 후속. */
const manifestFile = (wsId) => join(paths(wsId).vault, '_imported', 'manifest.json');

async function loadManifest(wsId) {
  const m = await readJsonLenient(manifestFile(wsId), { version: 1, sources: {} });
  return m && typeof m === 'object' && m.sources ? m : { version: 1, sources: {} };
}

/* ── 소스 볼트 스캔 — 읽기 전용. 도트 항목(설정·휴지통)은 개수만 세고 내려가지 않는다. */
async function scanVault(srcDir) {
  const entries = [];
  const skipped = [];
  let configSkipped = 0;
  async function walk(dir, relBase) {
    let names = [];
    try { names = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.name.startsWith('.')) { configSkipped += 1; continue; } // .obsidian/·.trash/·.DS_Store — 통째로
      if (e.isSymbolicLink()) { skipped.push({ rel, reason: 'symlink' }); continue; } // export.mjs와 같은 근거
      if (e.isDirectory()) { await walk(join(dir, e.name), rel); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = await stat(join(dir, e.name)); } catch { continue; } // 스캔 중 삭제 — 조용히 제외
      entries.push({ rel, size: st.size, mtime: st.mtime });
    }
  }
  await walk(srcDir, '');
  return { entries, skipped, configSkipped };
}

/** 트리 조각 정리 — 원래 이름을 최대한 그대로 둔다(옵시디언과 같은 트리). 윈도우에서 못 쓰는 문자·제어 문자만 바꾸고, 점으로 시작하는 조각은
    숨김이 되지 않게 앞에 '_'를 붙인다(스캔이 이미 점 항목을 건너뛰므로 실제로는 생기지 않는다 — 방어). (export: 회귀 테스트용) */
export function treeSegment(name) {
  const s = String(name).replace(/[\u0000-\u001f]/g, '').replace(/[\\/:*?"<>|]/g, '-').replace(/[. ]+$/g, '').trim().slice(0, 120);
  if (!s || s === '..' || s === '.') return 'untitled';
  return s.startsWith('.') ? `_${s}` : s;
}

// 기억 폴더의 정해진 자리(그라운드 층 판정이 경로로 쓴다) — 가져온 볼트가 이 이름이면 뒤에 '-vault'를 붙여 층이 섞이지 않게 한다
const RESERVED_TOP = new Set(['journal', 'notes', 'conversations', 'org', 'projects', 'files']);

/** 이 소스 볼트를 둘 vault/<볼트명> 자리. 다른 소스가 이미 쓰는 이름이거나 같은 이름 폴더가 있으면 접미 번호. */
async function pickTreeRoot(vault, src, manifest, dryRun) {
  let base = treeSegment(basename(src));
  if (RESERVED_TOP.has(base.toLowerCase()) || base.startsWith('_')) base = `${base}-vault`;
  const taken = new Set(Object.entries(manifest.tree ?? {}).filter(([k]) => k !== src).map(([, v]) => String(v?.root ?? '').toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (taken.has(name.toLowerCase())) continue;
    if (existsSync(join(vault, name))) { if (n > 999) throw err('copy-failed', 'tree-root'); continue; }
    return name;
  }
}

/** 같은 폴더에서 비어 있는 형제 이름(이름-2.md, 이름-3.md …). 덮지 않기 위한 새 사본 자리.
    taken = 이번 계획이 이미 잡은 대상(소문자 절대 경로) — 디스크에 아직 없는 같은 계획의 대상도 피한다(독립 검수 중간-5). */
async function freeSibling(target, taken) {
  const dir = dirname(target), name = basename(target);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  const have = new Set((await readdir(dir).catch(() => [])).map((x) => x.toLowerCase()));
  for (let n = 2; ; n += 1) { const c = `${stem}-${n}${ext}`; if (!have.has(c.toLowerCase()) && !taken.has(join(dir, c).toLowerCase())) return join(dir, c); }
}

const REASON_LABEL = {
  ko: {
    template: '템플릿(서식) 폴더', empty: '빈 노트', 'unknown-type': 'Argo가 읽을 수 없는 형식',
    'too-large': '200MB 초과 — 복사하지 않음(원본은 볼트에 그대로)', symlink: '심링크(바로가기) — 복사하지 않음',
    sensitive: 'Argo 제어파일과 같은 이름 — 복사하지 않음(원본은 볼트에 그대로)',
    'user-deleted': '이전 임포트에서 가져왔다가 앱에서 삭제한 항목 — 되살리지 않음',
    'ambiguous-link': '같은 이름의 노트가 여러 개 — 링크는 먼저 배치된 쪽으로 연결',
    'kept-edited-copy': '원본과 앱 사본이 둘 다 바뀜 — 앱 사본은 그대로 두고 옆에 새 사본으로 가져옴',
  },
  en: {
    template: 'template folder', empty: 'empty note', 'unknown-type': 'format Argo cannot read',
    'too-large': 'over 200MB — not copied (original stays in your vault)', symlink: 'symlink — not copied',
    sensitive: 'same name as an Argo control file — not copied (original stays in your vault)',
    'user-deleted': 'imported before and deleted in the app — not resurrected',
    'ambiguous-link': 'duplicate note names — links point to the first one placed',
    'kept-edited-copy': 'changed both in your vault and in the app — the app copy is kept and a new copy is placed next to it',
  },
};

/** 옵시디언 볼트 임포트 본체. dryRun=true면 복사 없이 분류 계획만 반환한다. */
export async function importObsidianVault(wsId, srcPath, { dryRun = false } = {}) {
  const p = paths(wsId);
  if (!existsSync(p.company)) throw err('no-company', wsId);
  // 소스 검증 재사용 — 절대경로·존재·디렉토리·루트 전체 거부·보호 구역 "안" 거부·realpath 봉인.
  const src = await validateWorkRoot(srcPath);
  // 조상 거부(검수 CRITICAL-1): validateWorkRoot는 WS_ROOT·~/.argo를 "포함하는" 조상을 의도적으로
  // 허용한다(러너 책상 개방의 기존 한계와 동일 계열). 임포트는 읽은 것을 회사 vault로 복사하므로
  // 같은 예외가 "타 회사 자격·대화를 이 회사로 평문 흡입"이 된다 — 임포트 전용으로 막는다.
  const canon = async (t) => { try { return await realpath(t); } catch { return t; } };
  for (const zone of await Promise.all([WS_ROOT, join(homedir(), '.argo')].map(canon))) {
    if (insideFold(zone, src) || fold(zone) === fold(src)) throw err('protected', src);
  }
  return withLock(`obsidian-import:${wsId}`, () => runImport(wsId, src, { dryRun }));
}

async function runImport(wsId, src, { dryRun }) {
  const p = paths(wsId);
  if (!dryRun) await writeStatus(wsId, { phase: 'scan' });
  const { entries, skipped, configSkipped } = await scanVault(src);

  // 소스 안에 Argo 회사 데이터가 있으면 통째로 중단(재검수 MEDIUM-A) — 조상 거부는 "이 프로세스의"
  // WS_ROOT·~/.argo만 보므로, 옛 백업·다른 기기 사본·내보내기 결과물이 소스에 섞여 있으면 대화·
  // 페르소나가 회사 기억으로 둔갑해 들어온다. company.json은 회사 폴더의 확정 마커라 이 신호 하나로
  // 그 표면 전체를 닫는다. (진짜 옵시디언 볼트에 우연히 있는 company.json이면 — 치우고 다시 실행)
  const wsMarker = entries.find((e) => basename(e.rel) === 'company.json');
  if (wsMarker) throw err('contains-workspace', wsMarker.rel);
  if (entries.length > MAX_COUNT) throw err('too-many', String(entries.length));
  const totalBytes = entries.reduce((a, e) => a + e.size, 0);
  if (totalBytes > MAX_TOTAL_BYTES) throw err('too-big', String(totalBytes));

  const manifest = await loadManifest(wsId);
  // 트리 배치(2026-12-09 그라운드 재설계)는 manifest.tree[src]에 따로 적는다. 옛 평탄화 배치(manifest.sources)는 건너뛰기 판정에 쓰지 않는다 —
  // 옛 방식으로 들어온 사본이 있어도 새 트리로 다시 가져와야 「옵시디언과 똑같은 트리」가 된다. 옛 기록은 지우지 않는다(정리 대상 목록의 근거).
  manifest.tree ??= {};
  const book = manifest.tree[src] ?? (manifest.tree[src] = { root: null, files: {} });
  if (!book.root) book.root = await pickTreeRoot(p.vault, src, manifest, dryRun);
  const rootAbs = join(p.vault, ...book.root.split('/'));

  // ── 플랜: 원래 폴더 구조 그대로 vault/<볼트명>/ 아래로. 쓰기는 아직 없다(드라이런은 집계만).
  //    본문은 보관하지 않는다 — 쓰기 시점에 다시 읽는다(검수 MED-1).
  const plan = [];               // { rel, size, mtime, dest(journal|notes|files), isMd, target(절대), targetRel('vault/…') }
  const unsorted = [];           // 트리 방식에서는 미분류가 없다(모든 형식이 제자리에 간다) — 응답 모양 유지용
  const already = [];
  const warnings = [];
  const noteMap = new Map();     // 링크 타깃 키(소문자·확장자 없음) → 새 rel(vault 기준, 확장자 없음)
  const attMap = new Map();      // 첨부 키(소문자·확장자 포함) → vault 기준 rel(확장자 포함)
  const mapNote = (rel, vaultRel) => {
    const keyFull = rel.toLowerCase().replace(/\.md$/i, '');
    const keyBase = keyFull.split('/').pop();
    for (const k of new Set([keyFull, keyBase])) {
      if (noteMap.has(k)) { if (k === keyBase && warnings.length < 200) warnings.push({ rel, reason: 'ambiguous-link' }); continue; }
      noteMap.set(k, vaultRel);
    }
  };
  const mapAtt = (rel, vaultRel) => {
    const keyFull = rel.toLowerCase();
    for (const k of new Set([keyFull, keyFull.split('/').pop()])) if (!attMap.has(k)) attMap.set(k, vaultRel);
  };

  // 이번 계획이 잡은 대상(소문자 절대 경로) — `a:b.md`와 `a-b.md`처럼 이름 정리 뒤 같은 대상이 되는 두 원본이 서로 덮지 않게(검수 중간-5)
  const taken = new Set();
  const claim = (abs) => { taken.add(abs.toLowerCase()); return abs; };
  for (const e of entries) {
    const { dest: kind, reason } = classifyVaultEntry(e.rel, e.size);
    if (kind === 'skip') { skipped.push({ rel: e.rel, reason }); continue; } // 설정·제어파일·너무 큰 파일 — 원본은 볼트에 그대로
    const segs = e.rel.split('/').map(treeSegment);
    const vaultRel = `${book.root}/${segs.join('/')}`;
    const isMd = /\.md$/i.test(e.rel);
    const dest = isMd ? (DAILY_RE.test(basename(e.rel)) ? 'journal' : 'notes') : 'files'; // 응답 집계 칸(옛 화면 호환) — 배치 위치는 모두 같은 트리
    const prev = book.files[e.rel];
    let target = join(p.vault, ...vaultRel.split('/'));
    if (prev) {
      // 지난번에 실제로 놓은 자리(새 사본으로 옆에 놓았을 수 있다 — 검수 낮음-7)
      const placed = prev.target?.startsWith('vault/') ? join(p.vault, ...prev.target.slice('vault/'.length).split('/')) : target;
      const placedRel = prev.target?.startsWith('vault/') ? prev.target.slice('vault/'.length) : vaultRel;
      const cur = await stat(placed).catch(() => null);
      if (!cur) { skipped.push({ rel: e.rel, reason: 'user-deleted' }); continue; } // 앱에서 지운 사본 — 되살리지 않는다(검수 MED-3)
      const untouched = cur.size === prev.wroteSize && Math.trunc(cur.mtimeMs) === Math.trunc(prev.wroteMtimeMs);
      if (prev.size === e.size && prev.mtimeMs === e.mtime.getTime()) {
        already.push({ rel: e.rel, reason: 'already-imported' });
        claim(placed);
        (isMd ? mapNote(e.rel, placedRel.replace(/\.md$/i, '')) : mapAtt(e.rel, placedRel));
        continue;
      }
      if (!untouched) { // 원본도 바뀌고 앱에서도 고친 사본 — 덮지 않고 옆에 새 사본(기억 유실 금지). 대장은 새 사본을 가리킨다(다음 가져오기가 또 사본을 만들지 않게)
        claim(placed);
        const alt = claim(await freeSibling(placed, taken));
        const altRel = `${placedRel.slice(0, placedRel.lastIndexOf('/') + 1)}${basename(alt)}`;
        plan.push({ ...e, dest, isMd, target: alt, targetRel: `vault/${altRel}`, bookKey: e.rel });
        warnings.push({ rel: e.rel, reason: 'kept-edited-copy' });
        (isMd ? mapNote(e.rel, altRel.replace(/\.md$/i, '')) : mapAtt(e.rel, altRel));
        continue;
      }
      target = placed; // 앱에서 고치지 않은 사본 — 그 자리를 새 원본으로 갱신
    } else if (existsSync(target) || taken.has(target.toLowerCase())) { // 이 가져오기가 만들지 않은 같은 이름 파일·이번 계획의 다른 원본 — 덮지 않는다
      const alt = claim(await freeSibling(target, taken));
      const altRel = `${vaultRel.slice(0, vaultRel.lastIndexOf('/') + 1)}${basename(alt)}`;
      plan.push({ ...e, dest, isMd, target: alt, targetRel: `vault/${altRel}`, bookKey: e.rel });
      (isMd ? mapNote(e.rel, altRel.replace(/\.md$/i, '')) : mapAtt(e.rel, altRel));
      continue;
    }
    claim(target);
    const tRel = target === join(p.vault, ...vaultRel.split('/')) ? vaultRel : target.slice(p.vault.length + 1).split(sep).join('/');
    plan.push({ ...e, dest, isMd, target, targetRel: `vault/${tRel}`, bookKey: e.rel });
    (isMd ? mapNote(e.rel, tRel.replace(/\.md$/i, '')) : mapAtt(e.rel, tRel)); // 실제로 놓는 자리로 링크(재검수 낮음-6)
  }

  const counts = {
    journal: plan.filter((x) => x.dest === 'journal').length,
    notes: plan.filter((x) => x.dest === 'notes').length,
    files: plan.filter((x) => x.dest === 'files').length,
    unsorted: unsorted.length,
    already: already.length,
    skipped: skipped.length,
    configSkipped,
    total: entries.length,
  };
  const cap = (list, n) => list.slice(0, n);
  const summary = {
    dryRun,
    src,
    root: `vault/${book.root}`, // 가져온 트리의 뿌리(화면의 기억 폴더 트리에서 이 폴더를 연다)
    ...counts,
    unsortedItems: cap(unsorted, 200),
    skippedItems: cap(skipped, 200),
    // 첨부로 "무엇이" 들어오는지 실행 전에 보여준다 — 개수만 보여주면 볼트 아닌 폴더를 고른
    // 오조작(문서 폴더 통째 등)을 사용자가 알아챌 지점이 없다(검수 HIGH-1의 UI 축).
    filesItems: cap(plan.filter((x) => x.dest === 'files').map((x) => x.rel), 200),
    warnings: cap(warnings, 50),
  };
  if (dryRun) return summary;

  // ── 실행: 복사·쓰기. 실패 시 남은 것은 중단하되, 이미 배치된 것은 그대로 둔다(추가형 — 손상 없음).
  //    manifest는 성공분까지 반영해 재실행이 이어받는다.
  let done = 0;
  await mkdir(join(p.vault, '_imported'), { recursive: true }); // manifest 주기 저장·리포트가 여기 산다
  await writeStatus(wsId, { phase: 'copy', done, total: plan.length });
  try {
    for (const item of plan) {
      await mkdir(dirname(item.target), { recursive: true });
      if (item.isMd) {
        // 쓰기 시점 재읽기(플랜에 본문 보관 금지 — 검수 MED-1) + 원자 쓰기(반쪽 노트 방지)
        const content = await readFile(join(src, item.rel), 'utf8');
        await writeJsonAtomic(item.target, rewriteLinks(content, { noteMap, attMap, wsId }));
      } else {
        await copyFile(join(src, item.rel), item.target); // mode 복원 없음 — export.mjs와 같은 근거(exFAT 함정)
      }
      // 원본 mtime 복원 — 10년치 노트가 전부 "오늘 갱신"이 되어 인덱스 최상단을 점령하는 것 방지
      await utimes(item.target, item.mtime, item.mtime).catch(() => {});
      if (item.bookKey) { // 다음 가져오기가 「앱에서 고치지 않은 사본」인지 가릴 수 있게 쓴 직후의 크기·시각을 적는다
        const w = await stat(item.target);
        book.files[item.bookKey] = { target: item.targetRel, size: item.size, mtimeMs: item.mtime.getTime(), wroteSize: w.size, wroteMtimeMs: w.mtimeMs };
      }
      done += 1;
      if (done % 25 === 0) {
        await writeStatus(wsId, { phase: 'copy', done, total: plan.length });
        await writeJsonAtomic(manifestFile(wsId), manifest).catch(() => {}); // 중단돼도 재실행이 이어받게 주기 저장
      }
    }
  } catch (e) {
    await writeJsonAtomic(manifestFile(wsId), manifest).catch(() => {});
    await writeStatus(wsId, { phase: 'error', error: String(e.message || e), done, total: plan.length });
    throw err('copy-failed', String(e.message || e));
  }
  await writeJsonAtomic(manifestFile(wsId), manifest);

  // 리포트 — 회사 언어. UI 요약(JSON)과 달리 전체 목록을 남긴다(캡 없음).
  const lang = (await loadCompany(wsId).catch(() => null))?.lang === 'en' ? 'en' : 'ko';
  const L = REASON_LABEL[lang];
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportRel = `vault/_imported/report-${ts}.md`;
  const lines = lang === 'ko' ? [
    `# 옵시디언 가져오기 리포트 — ${ts}`,
    '',
    `- 원본 볼트: ${src} (읽기만 했습니다 — 원본은 그대로입니다)`,
    `- 가져온 자리: vault/${book.root} (원래 폴더 구조 그대로)`,
    `- 일지 모양 노트 ${counts.journal} · 노트 ${counts.notes} · 첨부·기타 ${counts.files} · 이미 가져옴 ${counts.already} · 건너뜀 ${counts.skipped} (설정·숨김 항목 ${configSkipped})`,
    '',
    ...(unsorted.length ? ['## 미분류 — vault/_imported/unsorted/ 에 원본 그대로 보관', ...unsorted.map((u) => `- ${u.rel} — ${L[u.reason] ?? u.reason}`), ''] : []),
    ...(skipped.length ? ['## 건너뜀 — 복사하지 않음(원본은 볼트에 그대로)', ...skipped.map((s) => `- ${s.rel} — ${L[s.reason] ?? s.reason}`), ''] : []),
    ...(warnings.length ? ['## 경고', ...warnings.map((w) => `- ${w.rel} — ${L[w.reason] ?? w.reason}`), ''] : []),
  ] : [
    `# Obsidian import report — ${ts}`,
    '',
    `- Source vault: ${src} (read-only — your vault is untouched)`,
    `- Placed at: vault/${book.root} (original folder structure)`,
    `- Daily-note-shaped ${counts.journal} · Notes ${counts.notes} · Attachments/other ${counts.files} · Already imported ${counts.already} · Skipped ${counts.skipped} (config/hidden ${configSkipped})`,
    '',
    ...(unsorted.length ? ['## Unsorted — kept as-is under vault/_imported/unsorted/', ...unsorted.map((u) => `- ${u.rel} — ${L[u.reason] ?? u.reason}`), ''] : []),
    ...(skipped.length ? ['## Skipped — not copied (originals stay in your vault)', ...skipped.map((s) => `- ${s.rel} — ${L[s.reason] ?? s.reason}`), ''] : []),
    ...(warnings.length ? ['## Warnings', ...warnings.map((w) => `- ${w.rel} — ${L[w.reason] ?? w.reason}`), ''] : []),
  ];
  await writeJsonAtomic(join(p.root, reportRel), lines.join('\n') + '\n');

  await updateIndex(wsId).catch(() => {}); // 인덱스 실패가 임포트 성공을 뒤집지 않는다(파일은 이미 안전)
  const result = { ...summary, reportRel };
  await writeStatus(wsId, { phase: 'done', ...counts });
  return result;
}

/** 실행 모드에서만 폴더 생성 — 드라이런은 어떤 쓰기도 하지 않는다는 계약 유지. */
async function mkdirIfRun(dir, dryRun) {
  if (!dryRun) await mkdir(dir, { recursive: true });
}
