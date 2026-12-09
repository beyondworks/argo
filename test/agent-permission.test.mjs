// 에이전트별 권한(유건 요청 2026-12-08 「대화창 아래에 권한 설정, 모델 및 러너 선택 가능하게 해주고 이 기능들은 백단에서도 제대로 작동할 수 있게 구현」).
// 여기서 잠그는 것(파일·라우트 층 — 실제 턴·커넥터 게이트는 agent-permission-turn.test.mjs):
//  ① effectiveFullAuto(순수) — 전 입력에서 boolean, 'full'/'ask'만 회사 스위치를 대신한다(시드 고정 무작위 600회 + 표)
//  ② 무작위 조합에서 "주인 직접 턴이 아니면 풀 오토 아님"·"고위험(발송·삭제·결제·민감)은 풀 오토여도 결재" — chat.mjs·connectors.mjs와 같은 합성식
//  ③ updateAgentMeta permission 화이트리스트(저장·지움·무시), listAgents 정규화, 라우트 GET/PATCH 모양과 csrf 검사
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { mkdtemp } from './helpers/tmp.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from 'node:module';

register(new URL('./helpers/next-esm-resolve.mjs', import.meta.url)); // 라우트 실호출 — next/headers ESM 확장자 해석(api-error-lang.test.mjs와 같은 관례)

process.env.ARGO_ROOT = await mkdtemp(join(tmpdir(), 'argo-agent-perm-'));
const { effectiveFullAuto, normalizeAgentPermission, AGENT_PERMISSIONS } = await import('../src/permission-level.mjs');
const { connectorAlwaysNeedsApproval, connectorToolNeedsApproval } = await import('../src/connectors.mjs');
const { updateAgentMeta, readAgentCard, saveAgentCard } = await import('../src/persona.mjs');
const { listAgents } = await import('../src/hub.mjs');
const { paths } = await import('../src/workspace.mjs');

// 시드 고정 PRNG(mulberry32) — 새 의존성 없이 같은 순서를 되풀이한다(실패하면 seed·i로 재현)
function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SEED = 20261208;
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
// 카드에 실제로 들어올 수 있는 값 + 손편집·오타·타입 섞임
const PERM_POOL = ['', 'ask', 'full', 'Full', 'FULL', ' full', 'full ', 'auto', 'yes', 'true', 'none', 'approve', undefined, null, 0, 1, true, false, {}, [], ['full'], 'ask\nfull'];
const COMPANY_POOL = [true, false, undefined, null, 'true', 1, 0, 'false', {}, 'on'];

test('effectiveFullAuto 표 — full→true, ask→false, 빈 값은 회사 스위치(true일 때만)', () => {
  const rows = [
    ['', true, true], ['', false, false], ['ask', true, false], ['ask', false, false], ['full', true, true], ['full', false, true],
  ];
  for (const [agentPermission, companyFullAuto, want] of rows) {
    assert.equal(effectiveFullAuto({ companyFullAuto, agentPermission }), want, `perm=${agentPermission} company=${companyFullAuto}`);
  }
  assert.deepEqual([...AGENT_PERMISSIONS], ['ask', 'full']);
  // 인자 자체가 비정상이어도 예외 없이 false(전 입력 boolean)
  for (const bad of [undefined, null, 0, 'full', true, []]) assert.equal(effectiveFullAuto(bad), false, `인자=${JSON.stringify(bad)}`);
});

test('속성(시드 고정 600회) — effectiveFullAuto는 전 입력에서 boolean이고, 정확히 "full"/"ask"만 회사 스위치를 대신한다', () => {
  const r = mulberry32(SEED);
  for (let i = 0; i < 600; i++) {
    const agentPermission = pick(r, PERM_POOL);
    const companyFullAuto = pick(r, COMPANY_POOL);
    let out;
    assert.doesNotThrow(() => { out = effectiveFullAuto({ companyFullAuto, agentPermission }); }, `seed=${SEED} i=${i}`);
    assert.equal(typeof out, 'boolean', `seed=${SEED} i=${i}`);
    const norm = normalizeAgentPermission(agentPermission);
    assert.ok(norm === '' || norm === 'ask' || norm === 'full');
    if (agentPermission === 'full') assert.equal(out, true, `i=${i}`);
    else if (agentPermission === 'ask') assert.equal(out, false, `i=${i}`);
    else assert.equal(out, companyFullAuto === true, `오버라이드가 아닌 값(${JSON.stringify(agentPermission)})은 회사 스위치만 따라야 한다 — i=${i}`);
  }
});

// chat.mjs(`fullAuto = effectiveFullAuto(...) && ownerDirect`)와 connectors.mjs(`turnFullAuto !== false && fullAutoAllowed && effectiveFullAuto(...)` →
// needsApprovalNow: 기본 게이트가 결재를 요구하는 도구에서 fullAuto면 connectorAlwaysNeedsApproval만 남긴다)의 합성식을 그대로 옮긴 판정.
function approvalRequired({ agentPermission, companyFullAuto, ownerDirect, msgrAllowed, tool, annotations }) {
  const turnFullAuto = effectiveFullAuto({ companyFullAuto, agentPermission }) && ownerDirect;            // chat.mjs
  const gateFullAuto = turnFullAuto !== false && msgrAllowed && effectiveFullAuto({ companyFullAuto, agentPermission }); // connectors.mjs
  const tools = [{ name: tool, annotations }];
  if (!connectorToolNeedsApproval(tool, tools, [], null)) return false;
  if (!gateFullAuto) return true;
  return connectorAlwaysNeedsApproval(tool, annotations);
}
const HIGH_RISK = [
  ['send_mail_demo', { readOnlyHint: false }], ['reply_message', { readOnlyHint: false }], ['delete_thread', { readOnlyHint: false, destructiveHint: true }],
  ['remove_file', { readOnlyHint: false }], ['charge_card', { readOnlyHint: false }], ['create_payment', { readOnlyHint: false }],
  ['update_sharing_permissions', { readOnlyHint: false }], ['set_api_key', { readOnlyHint: false }],
];
const NORMAL_WRITE = [['update_note_demo', { readOnlyHint: false }], ['create_page', { readOnlyHint: false }], ['update_block', { readOnlyHint: false }]];

test('속성(시드 고정 800회) — 주인 직접 턴이 아니면 풀 오토가 아니고, 고위험은 어느 권한·회사 설정에서도 결재, 일반 쓰기는 정확히 풀 오토일 때만 결재 없음', () => {
  // 전제: 이 표의 고위험 도구는 실제 분류기에서도 고위험이다(분류기를 바꾸면 이 테스트가 먼저 알린다)
  for (const [tool, ann] of HIGH_RISK) assert.equal(connectorAlwaysNeedsApproval(tool, ann), true, `${tool}는 고위험이어야 한다`);
  for (const [tool, ann] of NORMAL_WRITE) assert.equal(connectorAlwaysNeedsApproval(tool, ann), false, `${tool}는 일반 쓰기여야 한다`);
  const r = mulberry32(SEED + 1);
  let seenAuto = 0;
  for (let i = 0; i < 800; i++) {
    const agentPermission = pick(r, PERM_POOL);
    const companyFullAuto = pick(r, COMPANY_POOL);
    const ownerDirect = r() < 0.5;
    const msgrAllowed = r() < 0.8;
    const high = r() < 0.5;
    const [tool, annotations] = pick(r, high ? HIGH_RISK : NORMAL_WRITE);
    const turnFullAuto = effectiveFullAuto({ companyFullAuto, agentPermission }) && ownerDirect;
    if (!ownerDirect) assert.equal(turnFullAuto, false, `주인 직접 턴이 아닌데 풀 오토 — i=${i} perm=${JSON.stringify(agentPermission)}`);
    const need = approvalRequired({ agentPermission, companyFullAuto, ownerDirect, msgrAllowed, tool, annotations });
    if (high) assert.equal(need, true, `고위험 ${tool}가 결재 없이 — i=${i} perm=${JSON.stringify(agentPermission)} company=${JSON.stringify(companyFullAuto)}`);
    else {
      const expectAuto = ownerDirect && msgrAllowed && effectiveFullAuto({ companyFullAuto, agentPermission });
      assert.equal(need, !expectAuto, `i=${i}`);
      if (expectAuto) seenAuto++;
    }
  }
  assert.ok(seenAuto >= 10, `무작위가 풀 오토 칸을 거의 안 밟았다(${seenAuto}) — 속성이 공허해진다`);
});

const ws = 'perm-ws';
const CARD = '---\nname: 알파\nslug: a\nrole: r\nrunner: claude\n---\n\n# 알파 — r\n\n본문\n';
async function seed(extra = '') { await mkdir(paths(ws).agents, { recursive: true }); await writeFile(join(paths(ws).agents, 'a.md'), CARD.replace('runner: claude\n', `runner: claude\n${extra}`)); }

test('updateAgentMeta permission — ask/full 저장, 빈 값·null은 키 지움(회사 따름), 그 밖은 저장하지 않고 기존 값 유지, 다른 키 불변', async () => {
  await seed();
  assert.equal((await updateAgentMeta(ws, 'a', { permission: 'full' })).permission, 'full');
  assert.match((await readAgentCard(ws, 'a')).md, /^permission: full$/m);
  assert.equal((await updateAgentMeta(ws, 'a', { permission: 'ask' })).permission, 'ask');
  for (const bad of ['FULL', 'auto', 'full\nmodel: x', 'yes', 'none']) {
    const after = await updateAgentMeta(ws, 'a', { permission: bad });
    assert.equal(after.permission, 'ask', `${JSON.stringify(bad)}가 저장됐다`);
    assert.equal(after.model, undefined, '개행 섞인 값으로 다른 키가 주입됐다');
  }
  assert.equal((await updateAgentMeta(ws, 'a', { permission: '' })).permission, undefined, "''는 키를 지운다");
  assert.doesNotMatch((await readAgentCard(ws, 'a')).md, /^permission:/m);
  await updateAgentMeta(ws, 'a', { permission: 'full' });
  assert.equal((await updateAgentMeta(ws, 'a', { permission: null })).permission, undefined, 'null도 키를 지운다');
  // permission을 안 보내면(종전 화면) 손대지 않는다
  await updateAgentMeta(ws, 'a', { permission: 'ask' });
  const after = await updateAgentMeta(ws, 'a', { role: '새 역할' });
  assert.equal(after.permission, 'ask'); assert.equal(after.role, '새 역할'); assert.equal(after.runner, 'claude'); assert.equal(after.name, '알파');
});

test('updateAgentMeta orb — 0~15만 저장, null·빈 값·범위 밖은 키를 지운다(null이 0번 색으로 저장되지 않게, 독립 검수 낮음)', async () => {
  await seed();
  await updateAgentMeta(ws, 'a', { orb: 3 });
  assert.match((await readAgentCard(ws, 'a')).md, /^orb: 3$/m);
  for (const clear of [null, '', ' ', 16, -1, 'x']) {
    await updateAgentMeta(ws, 'a', { orb: 5 });
    await updateAgentMeta(ws, 'a', { orb: clear });
    assert.doesNotMatch((await readAgentCard(ws, 'a')).md, /^orb:/m, `orb=${JSON.stringify(clear)}는 지워야 한다`);
  }
  await updateAgentMeta(ws, 'a', { orb: 0 });
  assert.match((await readAgentCard(ws, 'a')).md, /^orb: 0$/m, '0은 정상 색 번호');
});

test('listAgents — permission을 정규화 값으로 싣는다(손편집 오타는 "")', async () => {
  await seed('permission: Full\n');
  assert.equal((await listAgents(ws)).find((a) => a.slug === 'a').permission, '');
  await seed('permission: full\n');
  assert.equal((await listAgents(ws)).find((a) => a.slug === 'a').permission, 'full');
  await seed();
  assert.equal((await listAgents(ws)).find((a) => a.slug === 'a').permission, '');
});

test('라우트 PATCH/GET /api/companies/[ws]/agents/[slug] — permission 저장·응답 모양, 무시된 값은 응답이 실제 저장값', async () => {
  await seed();
  await writeFile(join(process.env.ARGO_ROOT, ws, 'company.json'), JSON.stringify({ id: ws, name: 't', lang: 'ko' }));
  const route = await import('../app/api/companies/[ws]/agents/[slug]/route.js');
  const ctx = { params: Promise.resolve({ ws, slug: 'a' }) };
  const patch = (body, headers = {}) => route.PATCH(new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), ctx);
  let res = await patch({ permission: 'full' });
  assert.equal(res.status, 200);
  let j = await res.json();
  assert.equal(j.permission, 'full'); assert.equal(j.meta.permission, 'full');
  res = await patch({ permission: 'bogus' });
  j = await res.json();
  assert.equal(j.permission, 'full', '무시된 값 — 응답은 실제 저장값');
  const get = await route.GET(new Request('http://x'), { params: Promise.resolve({ ws, slug: 'a' }) });
  const g = await get.json();
  assert.equal(g.permission, 'full');
  res = await patch({ permission: '' });
  assert.equal((await res.json()).permission, '');
  // csrf — 다른 사이트에서 온 요청은 저장 전에 거절(회사 풀 오토 PUT과 같은 검사)
  res = await patch({ permission: 'full' }, { 'sec-fetch-site': 'cross-site' });
  assert.equal(res.status, 403);
  assert.doesNotMatch((await readAgentCard(ws, 'a')).md, /^permission:/m, 'cross-site 요청이 권한을 바꿨다');
  const put = await route.PUT(new Request('http://x', { method: 'PUT', headers: { 'sec-fetch-site': 'cross-site' }, body: JSON.stringify({ md: CARD.replace('runner: claude\n', 'runner: claude\npermission: full\n') }) }), ctx);
  assert.equal(put.status, 403);
  assert.doesNotMatch((await readAgentCard(ws, 'a')).md, /^permission:/m, 'cross-site PUT이 카드를 바꿨다');
  // 같은 사이트 요청은 그대로 통과(대조군)
  res = await patch({ permission: 'ask' }, { 'sec-fetch-site': 'same-origin' });
  assert.equal((await res.json()).permission, 'ask');
  const src = await readFile(new URL('../app/api/companies/[ws]/agents/[slug]/route.js', import.meta.url), 'utf8');
  for (const fn of ['PATCH', 'PUT']) {
    const body = src.slice(src.indexOf(`export async function ${fn}(`));
    assert.ok(body.indexOf('csrfDenied(req)') >= 0 && body.indexOf('csrfDenied(req)') < body.indexOf('guardCompany('), `${fn}: csrf가 guardCompany보다 먼저`);
  }
});

test('saveAgentCard(PUT 통째 저장) — 권한은 디스크 값 그대로: stale md가 키를 빼도 "ask"가 남고, md에 다른 값이 있어도 덮지 않는다(분리 검수 MEDIUM)', async () => {
  await seed();
  await updateAgentMeta(ws, 'a', { permission: 'ask' });
  const stale = CARD.replace('본문', '본문 고침'); // 권한을 고르기 전에 연 편집기의 md(키 없음)
  await saveAgentCard(ws, 'a', stale);
  let md = (await readAgentCard(ws, 'a')).md;
  assert.match(md, /^permission: ask$/m, 'stale md 저장이 "ask"를 지웠다 — 회사 풀 오토가 켜져 있으면 풀 오토로 승격된다');
  assert.match(md, /본문 고침/, '본문은 저장돼야 한다');
  await saveAgentCard(ws, 'a', CARD.replace('runner: claude\n', 'runner: claude\npermission: full\n'));
  assert.match((await readAgentCard(ws, 'a')).md, /^permission: ask$/m, '통째 저장이 권한을 "full"로 올렸다');
  await updateAgentMeta(ws, 'a', { permission: '' });
  await saveAgentCard(ws, 'a', CARD.replace('runner: claude\n', 'runner: claude\npermission: full\n'));
  md = (await readAgentCard(ws, 'a')).md;
  assert.doesNotMatch(md, /^permission:/m, '권한 없는 카드가 통째 저장으로 "full"이 됐다');
});

test('updateAgentMeta archived — true면 카드에 archived: true, false·빈 값은 키를 지우고 listAgents가 그대로 싣는다(사이드바 보관, 2026-12-09)', async () => {
  await seed();
  await updateAgentMeta(ws, 'a', { archived: true });
  assert.match((await readAgentCard(ws, 'a')).md, /^archived: true$/m);
  assert.equal((await listAgents(ws)).find((x) => x.slug === 'a')?.archived, true);
  await updateAgentMeta(ws, 'a', { archived: false });
  assert.doesNotMatch((await readAgentCard(ws, 'a')).md, /^archived:/m);
  assert.equal((await listAgents(ws)).find((x) => x.slug === 'a')?.archived, false);
});
