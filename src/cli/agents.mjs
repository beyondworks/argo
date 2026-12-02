// argo 에이전트 관리 명령 — 해고(/fire·argo fire)·목록(argo agents)·카드 보기(argo agent <이름>)·일하는 방식 규칙(argo agent <이름> rule add|remove).
// 서버에 CLI만 깐 사용자가 앱 없이 막히던 것만 넣는다(2026-12-02 유건 「/fire 명령이랑 필요한 명령어 넣어줘.」).
// 저장은 앱 화면·API와 같은 함수만 쓴다: 해고 = persona.removeAgentCard(app/api/companies/[ws]/agents/[slug] DELETE), 규칙 = persona.setAgentRules(카드 화면 규칙 편집기·PATCH rules),
// 목록 = hub.scanAgents(GET agents). 새 삭제·저장 로직을 만들지 않는다. 문구는 bin/argo.mjs의 T.ag(ko·en)가 준다.
import { similarAgents, termSafe } from './ui.mjs';

/** 이름 비교용 — 앞뒤 공백·대소문자·유니코드 정규화만 맞춘다(오타 허용은 similarAgents가 안내만 한다). */
const norm = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase();

/** 해고·보기·규칙 대상 찾기(순수) — slug가 정확히 같으면 그 에이전트, 아니면 표시 이름이 정확히 같은 에이전트.
    표시 이름이 같은 에이전트가 둘 이상이거나 slug가 다른 에이전트의 표시 이름과 겹치면 고르지 않는다 — '@slug'로 다시(slug만 본다)(ambiguous — slug로 다시). 못 찾으면 none(비슷한 이름은 호출부가 similarAgents로 안내). */
export function findAgent(want, crews = []) {
  const w = norm(want);
  if (!w) return { none: true };
  // '@slug' — slug만 본다(이름이 겹쳐 고를 수 없을 때 안내하는 형식). 같은 이름으로 두 번 영입하면 slug가 bob·bob-2, 이름은 둘 다 bob이 된다(persona createAgentCard)
  if (w.startsWith('@') && w.length > 1) { const hit = crews.find((c) => norm(c.slug) === w.slice(1)); return hit ? { crew: hit } : { none: true }; }
  const bySlug = crews.find((c) => norm(c.slug) === w);
  const byName = crews.filter((c) => norm(c.name) === w);
  // 한 에이전트의 slug가 다른 에이전트의 표시 이름과 같으면 고르지 않는다 — 해고 대상을 잘못 짚지 않게(분리 검수 LOW)
  if (bySlug && byName.some((c) => c !== bySlug)) return { ambiguous: [bySlug, ...byName.filter((c) => c !== bySlug)] };
  if (bySlug) return { crew: bySlug };
  if (byName.length === 1) return { crew: byName[0] };
  if (byName.length > 1) return { ambiguous: byName };
  return { none: true };
}

/** 해고 확인(순수) — 앱의 확인 창(DangerModal requireText = 이름 || slug)처럼 그 에이전트의 이름을 그대로 다시 쳐야 한다. slug를 쳐도 된다(둘 다 그 에이전트만 가리킨다). */
export function fireConfirmed(typed, crew) {
  const t = String(typed ?? '').normalize('NFC').trim();
  if (!t || !crew) return false;
  return t === String(crew.name || crew.slug).normalize('NFC').trim() || t === crew.slug;
}

/** 규칙 한 줄 검사(순수) — 비었거나 제어·방향 바꾸기 문자가 있으면 거절(카드 지시문 조작 방어 — argo-self 규칙 추가와 같은 문자 집합). 공백은 한 칸으로.
    앞의 목록 기호(-·* 뒤 공백)는 떼고(공백 없는 -5도·**굵게**는 그대로), '('로 시작하는 줄은 거절한다 — 카드 규칙 파서(persona rulesOf)가 '(' 줄을 안내 문구로 보고 목록에서 빼서, 저장돼도 안 보이는 규칙이 된다. */
export function ruleText(raw) {
  const s = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[-*](\s+|$)/, '').trim();
  if (!s) return { error: 'empty' };
  if (s.startsWith('(')) return { error: 'paren' };
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(s)) return { error: 'invalid' };
  return { value: s };
}

// slug(카드 파일 이름)도 다른 기기에서 동기화로 올 수 있다 — 이름처럼 제어 문자를 지우고 낸다(분리 검수 LOW)
const label = (c) => (c.name && c.name !== c.slug ? `${termSafe(c.slug)} (${termSafe(c.name)})` : termSafe(c.slug));

/** 못 찾음·여럿 안내 — 해고·보기·규칙 공용. 반환 false(종료 코드 1). */
function notFound(want, crews, hit, { T, error }) {
  if (!crews.length) { error(T.ag.none); return false; }
  if (hit.ambiguous) { error(T.ag.ambiguous(termSafe(want), hit.ambiguous.map((c) => `@${label(c)}`))); return false; }
  error(T.noSuchAgent(termSafe(want), similarAgents(want, crews).map(label)));
  error(T.ag.listHint);
  return false;
}

/** 대상 에이전트 — { crew, crews } 또는 null(안내를 이미 냈다). */
async function target(ws, want, io) {
  const { listAgents } = await import('../hub.mjs');
  const crews = await listAgents(ws);
  if (!String(want ?? '').trim()) { io.error(io.usage); return null; }
  const hit = findAgent(want, crews);
  if (!hit.crew) { notFound(want, crews, hit, io); return null; }
  return { crew: hit.crew, crews };
}

/**
 * 해고 — 앱과 같은 removeAgentCard(카드는 agents/.archive로 옮기고 지우지 않는다, 직통 봇·고정 작업 폴더 정리, 그 에이전트 루틴 끄기).
 * 실수 방지: yes가 아니면 이름을 다시 쳐야 하고(canAsk), 물을 수 없는 실행(파이프·스크립트)은 --yes 없이 거절한다.
 * 반환 { ok, slug? }. detach = 메신저 파견 행 분리(앱 DELETE 라우트와 같은 detachFiredCrew — 계정 모드만, 실패해도 다음 미러가 처리).
 */
export async function fireAgent(ws, want, { yes = false, canAsk = false, ask, T, log = console.log, error = console.error, detach = null, usage = T?.ag?.fireUsage } = {}) {
  const io = { T, error, usage };
  const t = await target(ws, want, io); if (!t) return { ok: false };
  const { crew } = t;
  const shown = termSafe(crew.name || crew.slug);
  if (!yes) {
    // 다시 칠 명령 — slug만으로 이 에이전트가 정해지면 slug, 이름이 겹치면 '@slug'
  if (!canAsk) { error(T.ag.fireNeedYes(termSafe(findAgent(crew.slug, t.crews).crew === crew ? crew.slug : `@${crew.slug}`))); return { ok: false }; }
    log(T.ag.fireWarn(shown, termSafe(crew.slug)));
    if (!fireConfirmed(await ask(T.ag.fireAsk(shown)), crew)) { log(T.ag.fireCancelled); return { ok: false }; }
  }
  const { loadRoutines } = await import('../routines.mjs');
  const onBefore = (await loadRoutines(ws).catch(() => [])).filter((r) => r.agentSlug === crew.slug && r.enabled !== false).length;
  const { removeAgentCard } = await import('../persona.mjs');
  try { await removeAgentCard(ws, crew.slug); }
  catch (e) { error(e?.errorCode === 'crew_not_found' ? T.noSuchAgent(termSafe(want), []) : T.failed(String(e?.message || e).slice(0, 300))); return { ok: false }; }
  // 루틴 결과는 실제 파일로 다시 본다 — removeAgentCard는 루틴 끄기 실패를 삼키고 해고를 끝낸다(그때 "껐다"고 말하지 않는다)
  const onAfter = (await loadRoutines(ws).catch(() => null))?.filter((r) => r.agentSlug === crew.slug && r.enabled !== false).length ?? null;
  if (detach) await detach(ws, crew.slug).catch(() => {});
  log(T.ag.fired(shown, termSafe(crew.slug)));
  log(onBefore === 0 ? T.ag.firedNoRoutines : onAfter === 0 ? T.ag.firedRoutinesOff(onBefore) : T.ag.firedRoutinesLeft(onAfter ?? onBefore));
  return { ok: true, slug: crew.slug };
}

/** 목록 — 앱 목록(GET agents)과 같은 scanAgents. 못 읽은 카드가 있으면 수를 알린다. */
export async function listAgentsCmd(ws, { T, log = console.log, error = console.error } = {}) {
  const { scanAgents } = await import('../hub.mjs');
  const { agents, broken } = await scanAgents(ws);
  if (!agents.length) log(T.ag.none);
  for (const a of agents) {
    const engine = [a.runner || T.ag.auto, a.model].filter(Boolean).map(termSafe).join(' · ');
    log(`  ${termSafe(a.slug)}${a.name !== a.slug ? `  ${termSafe(a.name)}` : ''}${a.role ? ` — ${termSafe(a.role)}` : ''}  [${engine}]`);
  }
  if (broken?.count) error(T.ag.broken(broken.count, broken.names.map(termSafe).join(', ')));
  if (agents.length) log(T.ag.showHint);
  return true;
}

/** 카드 보기 — 이름·역할·팀·러너·모델·추론 강도·일하는 방식 규칙(번호). 앱 카드 화면과 같은 readAgentCard·cardRules. */
export async function showAgent(ws, want, { T, log = console.log, error = console.error } = {}) {
  const t = await target(ws, want, { T, error, usage: T.ag.agentUsage }); if (!t) return false;
  const { readAgentCard, cardRules } = await import('../persona.mjs');
  const { md, meta } = await readAgentCard(ws, t.crew.slug);
  const s = (v, empty) => (v ? termSafe(v) : empty);
  log(T.ag.card({ name: s(meta.name, termSafe(t.crew.slug)), slug: termSafe(t.crew.slug), role: s(meta.role, '-'), team: s(meta.team, '-'), runner: s(meta.runner, T.ag.auto), model: s(meta.model, T.ag.defaultModel), effort: s(meta.effort, T.ag.defaultEffort) }));
  printRules(cardRules(md), { T, log });
  return true;
}

function printRules(rules, { T, log }) {
  log(T.ag.rulesHead(rules.length));
  rules.forEach((r, i) => log(`    ${i + 1}. ${termSafe(r)}`));
}

/** 일하는 방식 규칙 더하기·지우기 — 카드 화면 규칙 편집기와 같은 setAgentRules(섹션 통째 교체). 지우기는 번호(argo agent <이름>에 보이는 번호). */
export async function ruleCmd(ws, want, action, arg, { T, log = console.log, error = console.error } = {}) {
  if (!['add', 'remove'].includes(action)) { error(T.ag.ruleUsage); return false; }
  const t = await target(ws, want, { T, error, usage: T.ag.ruleUsage }); if (!t) return false;
  const { readAgentCard, cardRules, setAgentRules } = await import('../persona.mjs');
  const rules = cardRules((await readAgentCard(ws, t.crew.slug)).md);
  let next;
  if (action === 'add') {
    const r = ruleText(arg);
    if (r.error) { error(r.error === 'empty' ? T.ag.ruleUsage : r.error === 'paren' ? T.ag.ruleParen : T.ag.ruleInvalid); return false; }
    if (rules.includes(r.value)) { error(T.ag.ruleExists); return false; }
    next = [...rules, r.value];
  } else {
    const n = /^\d+$/.test(String(arg ?? '').trim()) ? Number(String(arg).trim()) : NaN;
    if (!(n >= 1 && n <= rules.length)) { error(rules.length ? T.ag.ruleNoNumber(String(arg ?? '').trim() || '-', rules.length) : T.ag.ruleNone); return false; }
    next = rules.filter((_, i) => i !== n - 1);
  }
  const saved = await setAgentRules(ws, t.crew.slug, next);
  log(action === 'add' ? T.ag.ruleAdded(termSafe(t.crew.name || t.crew.slug)) : T.ag.ruleRemoved(termSafe(t.crew.name || t.crew.slug), termSafe(rules[Number(String(arg).trim()) - 1])));
  printRules(saved.rules ?? next, { T, log });
  return true;
}
