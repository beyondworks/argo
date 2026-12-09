// 홈 모듈 「할 일」·「대기 작업」 저장소 — 유건 2026-12-08 「모듈에 '대기 작업', '할 일' 추가.」(Aimee 홈 카드 참고).
//  - todo  = 사장 자신의 할 일(화면이 due로 지남·오늘·곧을 그린다)
//  - queue = 나중에 에이전트에게 넘길 일(slug = 대상 에이전트, 없어도 된다)
// 저장: 회사 폴더 todos.json 하나(사용자 자료 — 기억 아님). 끝낸 항목은 남기고(화면 「끝낸 항목 N개 보기」),
// 지우기는 표시만 한다(removedAt — 실수로 지운 것을 되돌린다). 지운 지 REMOVED_KEEP_MS가 지난 항목만 다음 쓰기·병합에서 정말로 뺀다.
//
// 동시성: 읽고-고쳐-쓰기는 withLock(file) 안에서만 한다 — 같은 프로세스는 체인, 다른 프로세스(앱 사이드카·CLI·상주)는 `todos.json.lockd`.
// 동기화(sync.mjs)도 같은 파일 잠금을 잡는다(isFileLockedRel). 쓰기는 writeJsonAtomic(tmp → fsync → rename).
//
// 두 기기 병합(mergeTodos, sync.mjs 양쪽 변경 분기): 항목 id 단위 합집합, 같은 id는 updatedAt이 늦은 쪽이 이긴다(항목별 LWW).
// updatedAt이 같으면 JSON 문자열이 사전순으로 큰 쪽 — 어느 기기에서 합쳐도 같은 결과(교환·결합·멱등).
// 기기 시계가 어긋나면 늦은 시계 쪽 편집이 이긴다(항목 단위라 다른 항목은 잃지 않는다).
// 지우기도 편집 하나다 — 한 기기가 지운 뒤 동기화 전에 다른 기기가 같은 항목을 더 늦게 고치면(끝냄 등) 그 편집이 이겨 항목이 다시 보인다
// (사라지는 쪽보다 보이는 쪽이 안전 — 다시 지우면 된다). 30일이 지나 정말로 뺀 항목도 옛 사본을 가진 기기가 그 항목을 고쳐 올리면 돌아온다.
// 폴링·주기 쓰기 없음 — 쓰기는 사용자 동작(POST)과 동기화 병합뿐이고, 상태가 안 바뀌는 동작(같은 done 값·이미 지운 항목 지우기)은 쓰지 않는다.
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { paths } from './workspace.mjs';
import { readJson, writeJsonAtomic } from './jsonstore.mjs';
import { withLock } from './mutex.mjs';
import { codedError } from './coded-error.mjs';

export const TODO_KINDS = Object.freeze(['todo', 'queue']);
export const TODO_TEXT_MAX = 500;
export const TODO_MAX_ACTIVE = 1000;   // 지우지 않은 항목(끝낸 것 포함) 상한
export const TODO_MAX_STORED = 2000;   // 지운 표시까지 합친 파일 상한 — 넘으면 오래 지운 것부터 뺀다
export const REMOVED_KEEP_MS = 30 * 24 * 60 * 60 * 1000; // 지운 항목 되돌리기 기간(30일)
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/; // 에이전트 카드 이름 규칙(persona.mjs와 같다)
const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const todosFile = (wsId) => join(paths(wsId).root, 'todos.json');
// mkParent:false + 회사 확인 — 없는(또는 그새 보관된) 회사에 유령 폴더·todos.json을 만들지 않는다(company.json·크루 카드와 같은 규약, mutex.mjs).
// 회사가 없으면 errorCode 없는 오류 → 라우트가 500 todos_save_failed로 내린다.
const lockTodos = (wsId, fn) => withLock(`todos:${wsId}`, async () => {
  if (!existsSync(paths(wsId).company)) throw Object.assign(new Error(`회사가 없습니다: ${wsId}`), { code: 'ENOCOMPANY' });
  return fn();
}, { file: todosFile(wsId), mkParent: false });

const MSG = {
  todo_op_invalid: '알 수 없는 동작입니다',
  todo_bad_request: '요청 형식이 올바르지 않습니다',
  todo_kind_invalid: '종류는 할 일(todo) 또는 대기 작업(queue)이어야 합니다',
  todo_text_invalid: `내용은 1~${TODO_TEXT_MAX}자여야 합니다`,
  todo_due_invalid: '기한은 실제 날짜(YYYY-MM-DD)여야 합니다',
  todo_agent_not_found: '존재하지 않는 에이전트입니다',
  todo_limit: `할 일·대기 작업은 ${TODO_MAX_ACTIVE}개까지 둘 수 있습니다 — 끝낸 항목을 지운 뒤 다시 추가해 주세요`,
  todo_not_found: '항목을 찾을 수 없습니다',
};
const fail = (code) => codedError(code, MSG[code]);

/** 실제 달력 날짜인가(순수) — 2026-02-30·2026-13-01 같은 값을 거른다. */
export function isRealDate(s) {
  const m = typeof s === 'string' && DUE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** 저장된 항목 하나가 형식에 맞는가(순수) — 동기화로 들어온 손본 파일·옛 형식에서 깨진 항목을 걸러 화면이 죽지 않게. */
function validStored(it) {
  return it && typeof it === 'object' && typeof it.id === 'string' && ID_RE.test(it.id)
    && TODO_KINDS.includes(it.kind) && typeof it.text === 'string'
    && Number.isFinite(it.createdAt) && Number.isFinite(it.updatedAt);
}

/** 파일 내용 → 항목 배열(순수). 형식 밖 항목은 건너뛰고, 같은 id가 둘이면 늦은 쪽 하나만 남긴다. */
export function itemsOf(doc) {
  const raw = Array.isArray(doc?.items) ? doc.items : [];
  return mergeItemLists(raw.filter(validStored), []);
}

const later = (a, b) => {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b; // 같은 시각 — 내용으로 정해 어느 기기에서 합쳐도 같다
};

/** 오래 지운 항목 빼기 + 상한 정리(순수). now 주입 — 병합·시험이 결정적이게. */
export function pruneItems(items, now = Date.now()) {
  let out = items.filter((it) => !(it.removedAt && now - it.removedAt > REMOVED_KEEP_MS));
  if (out.length > TODO_MAX_STORED) { // 지운 표시가 너무 쌓였다 — 오래 지운 것부터 뺀다(지우지 않은 항목은 건드리지 않는다)
    const removed = out.filter((it) => it.removedAt).sort((a, b) => a.removedAt - b.removedAt || (a.id < b.id ? -1 : 1));
    const drop = new Set(removed.slice(0, out.length - TODO_MAX_STORED).map((it) => it.id));
    out = out.filter((it) => !drop.has(it.id));
  }
  return out;
}

function mergeItemLists(a, b) {
  const by = new Map();
  for (const it of [...a, ...b]) { const cur = by.get(it.id); by.set(it.id, cur ? later(cur, it) : it); }
  return [...by.values()].sort((x, y) => x.createdAt - y.createdAt || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/** 두 기기 병합(순수, sync.mjs 양쪽 변경 분기) — 항목 id 합집합 + 항목별 updatedAt LWW. 파싱 못 하는 쪽은 반대쪽을 그대로 쓴다.
    반환 Buffer. (export: 회귀 테스트용) */
export function mergeTodos(localBuf, remoteBuf, now = Date.now()) {
  const parse = (b) => { try { const o = JSON.parse(b.toString('utf8')); return o && typeof o === 'object' ? o : null; } catch { return null; } };
  const L = parse(localBuf), R = parse(remoteBuf);
  if (!L) return Buffer.from(remoteBuf);
  if (!R) return Buffer.from(localBuf);
  const items = pruneItems(mergeItemLists(itemsOf(L), itemsOf(R)), now);
  return Buffer.from(JSON.stringify({ v: 1, items }, null, 2));
}

async function load(wsId) { return itemsOf(await readJson(todosFile(wsId), { v: 1, items: [] })); }
async function save(wsId, items, now) { await writeJsonAtomic(todosFile(wsId), { v: 1, items: pruneItems(items, now) }); }

/** 화면에 내리는 모양 — updatedAt은 병합용 내부 값이라 뺀다. 지운 항목은 removedAt을 싣는다. */
export function publicItem(it) {
  const o = { id: it.id, kind: it.kind, text: it.text, done: !!it.done, createdAt: it.createdAt };
  if (it.doneAt) o.doneAt = it.doneAt;
  if (it.due) o.due = it.due;
  if (it.slug) o.slug = it.slug;
  if (it.removedAt) o.removedAt = it.removedAt;
  return o;
}

/** 목록 — 기본은 지우지 않은 항목(끝낸 것 포함), removed=true면 지운 항목만. 읽기는 잠그지 않는다(원자 쓰기라 늘 완전한 파일). */
export async function listTodos(wsId, { removed = false } = {}) {
  const items = await load(wsId);
  return items.filter((it) => (removed ? !!it.removedAt : !it.removedAt)).map(publicItem);
}

async function agentExists(wsId, slug) {
  if (!SLUG_RE.test(slug)) return false;
  try { return (await stat(join(paths(wsId).agents, `${slug}.md`))).isFile(); } catch { return false; }
}

/** 입력 검사(순수 부분) — 통과하면 정리된 값. */
export function checkAddInput({ kind, text, due, slug } = {}) {
  if (!TODO_KINDS.includes(kind)) throw fail('todo_kind_invalid');
  if (typeof text !== 'string') throw fail('todo_text_invalid');
  const t = text.trim();
  if (!t || t.length > TODO_TEXT_MAX) throw fail('todo_text_invalid');
  let d = null;
  if (due != null && due !== '') { if (!isRealDate(due)) throw fail('todo_due_invalid'); d = due; }
  let s = null;
  if (slug != null && slug !== '') { if (typeof slug !== 'string') throw fail('todo_agent_not_found'); s = slug; }
  return { kind, text: t, due: d, slug: s };
}

export async function addTodo(wsId, input, { now = Date.now() } = {}) {
  const v = checkAddInput(input);
  if (v.slug && !(await agentExists(wsId, v.slug))) throw fail('todo_agent_not_found');
  return lockTodos(wsId, async () => {
    const items = await load(wsId);
    if (items.filter((it) => !it.removedAt).length >= TODO_MAX_ACTIVE) throw fail('todo_limit');
    const it = { id: `td_${randomUUID().replace(/-/g, '').slice(0, 20)}`, kind: v.kind, text: v.text, done: false, createdAt: now, updatedAt: now };
    if (v.due) it.due = v.due;
    if (v.slug) it.slug = v.slug;
    items.push(it);
    await save(wsId, items, now);
    return publicItem(it);
  });
}

const checkId = (id) => { if (typeof id !== 'string' || !ID_RE.test(id)) throw fail('todo_not_found'); return id; };

/** 한 항목 고치기 — fn(item)이 바꾼 항목을 돌려주면 쓰고, 같은 항목(바뀐 것 없음)이면 쓰지 않는다. */
async function mutate(wsId, id, fn, now) {
  checkId(id);
  return lockTodos(wsId, async () => {
    const items = await load(wsId);
    const i = items.findIndex((it) => it.id === id);
    if (i < 0) throw fail('todo_not_found');
    const next = fn(items[i], items);
    if (next === items[i]) return publicItem(next); // 상태 그대로 — 쓰지 않는다
    // 시계가 뒤로 가도 이 편집이 병합에서 지지 않게 updatedAt은 늘 앞으로만 간다
    items[i] = { ...next, updatedAt: Math.max(now, items[i].updatedAt + 1) };
    await save(wsId, items, now);
    return publicItem(items[i]);
  });
}

export async function setTodoDone(wsId, id, done, { now = Date.now() } = {}) {
  if (typeof done !== 'boolean') throw fail('todo_bad_request');
  return mutate(wsId, id, (it) => {
    if (it.removedAt) throw fail('todo_not_found'); // 지운 항목은 먼저 되돌린다
    if (!!it.done === done) return it;
    const { doneAt: _drop, ...rest } = it;
    return done ? { ...rest, done: true, doneAt: now } : { ...rest, done: false };
  }, now);
}

export async function removeTodo(wsId, id, { now = Date.now() } = {}) {
  return mutate(wsId, id, (it) => (it.removedAt ? it : { ...it, removedAt: now }), now);
}

export async function restoreTodo(wsId, id, { now = Date.now() } = {}) {
  return mutate(wsId, id, (it, items) => {
    if (!it.removedAt) return it;
    // 되돌리기도 상한을 지킨다 — 지운 항목을 되살려 상한을 넘기지 않게(잠금 안에서 센다)
    if (items.filter((x) => !x.removedAt).length >= TODO_MAX_ACTIVE) throw fail('todo_limit');
    const { removedAt: _drop, ...rest } = it;
    return rest;
  }, now);
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

/** 고치기 입력 검사(순수 부분) — 준 칸만 검사해 정리된 값을 돌려준다. 빈 값('' 또는 null)은 기한·대상 에이전트를 지운다.
    글은 add와 같은 규칙(앞뒤 공백 자름, 1~TODO_TEXT_MAX자)이다. 고칠 칸이 하나도 없으면 todo_bad_request. */
export function checkEditInput(b = {}) {
  const out = {};
  if (has(b, 'text')) {
    if (typeof b.text !== 'string') throw fail('todo_text_invalid');
    const t = b.text.trim();
    if (!t || t.length > TODO_TEXT_MAX) throw fail('todo_text_invalid');
    out.text = t;
  }
  if (has(b, 'due')) {
    if (b.due === null || b.due === '') out.due = null;
    else if (!isRealDate(b.due)) throw fail('todo_due_invalid');
    else out.due = b.due;
  }
  if (has(b, 'slug')) {
    if (b.slug === null || b.slug === '') out.slug = null;
    else if (typeof b.slug !== 'string' || !SLUG_RE.test(b.slug)) throw fail('todo_agent_not_found');
    else out.slug = b.slug;
  }
  if (!Object.keys(out).length) throw fail('todo_bad_request');
  return out;
}

/** 고치기 — 준 칸만 바꾼다. id·kind·createdAt·done은 그대로 두고 updatedAt만 앞으로 간다(두 기기 병합 LWW).
    기한은 할 일(todo)만, 대상 에이전트는 대기 작업(queue)만 고칠 수 있다(다른 종류에 값을 주면 todo_bad_request).
    지운 항목은 되돌린 뒤에 고친다(todo_not_found). 바뀐 것이 없으면 쓰지 않는다. */
export async function editTodo(wsId, input, { now = Date.now() } = {}) {
  const b = input && typeof input === 'object' ? input : {};
  checkId(b.id);
  const v = checkEditInput(b);
  if (v.slug && !(await agentExists(wsId, v.slug))) throw fail('todo_agent_not_found');
  return mutate(wsId, b.id, (it) => {
    if (it.removedAt) throw fail('todo_not_found');
    if ('due' in v && v.due !== null && it.kind !== 'todo') throw fail('todo_bad_request');
    if ('slug' in v && v.slug !== null && it.kind !== 'queue') throw fail('todo_bad_request');
    const next = { ...it };
    if ('text' in v) next.text = v.text;
    for (const k of ['due', 'slug']) if (k in v) { if (v[k] === null) delete next[k]; else next[k] = v[k]; }
    const same = next.text === it.text && next.due === it.due && next.slug === it.slug;
    return same ? it : next;
  }, now);
}

/** POST 본문 → 동작(라우트가 부른다). 반환: 응답 본문의 item. */
export async function applyTodoOp(wsId, body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  switch (b.op) {
    case 'add': return addTodo(wsId, b);
    case 'done': return setTodoDone(wsId, b.id, b.done);
    case 'remove': return removeTodo(wsId, b.id);
    case 'restore': return restoreTodo(wsId, b.id);
    case 'edit': return editTodo(wsId, b);
    default: throw fail('todo_op_invalid');
  }
}
