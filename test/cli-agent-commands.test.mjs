// argo 에이전트 관리 명령 — 해고(argo fire·/fire)·목록(argo agents)·카드 보기(argo agent)·일하는 방식 규칙(argo agent <이름> rule add|remove).
// 서버에 CLI만 깐 사용자가 앱 없이 막히던 것(2026-12-02 유건 「/fire 명령이랑 필요한 명령어 넣어줘.」). 저장은 앱과 같은 함수(removeAgentCard·setAgentRules·scanAgents).
// 요점: ① 해고하면 카드가 agents/.archive로 옮겨지고(지우지 않음) 목록에서 빠지며 그 에이전트 루틴이 꺼진다 ② 이름을 다시 치지 않으면 해고하지 않는다
// ③ 물을 수 없는 실행(스크립트)은 --yes 없이 거절 ④ 없는 이름은 비슷한 이름을 안내 ⑤ 규칙 더하기·지우기는 카드 화면과 같은 결과
// ⑥ 대화 화면 /fire로 지금 대화 상대를 해고하면 남은 에이전트로 바꾼다. 격리 HOME·ARGO_CLI_HOME·ARGO_ROOT(실제 사용자 데이터를 건드리지 않는다).
import { test, after } from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp } from './helpers/tmp.mjs';
import { findAgent, fireConfirmed, ruleText } from '../src/cli/agents.mjs';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(REPO, 'bin', 'argo.mjs');
const mod = (f) => JSON.stringify(pathToFileURL(join(REPO, 'src', f)).href);

test('findAgent — slug·표시 이름이 정확히 같은 것만(대소문자·앞뒤 공백 무시), 이름이 겹치면 고르지 않는다', () => {
  const crews = [{ slug: 'nova', name: '노바' }, { slug: 'vega', name: 'Vega' }, { slug: 'a1', name: '같은 이름' }, { slug: 'a2', name: '같은 이름' }];
  assert.equal(findAgent('nova', crews).crew.slug, 'nova');
  assert.equal(findAgent(' NOVA ', crews).crew.slug, 'nova', '대소문자·공백');
  assert.equal(findAgent('노바', crews).crew.slug, 'nova', '표시 이름');
  assert.equal(findAgent('vega', crews).crew.slug, 'vega');
  assert.deepEqual(findAgent('같은 이름', crews).ambiguous.map((c) => c.slug), ['a1', 'a2'], '이름이 둘이면 slug로 다시');
  assert.equal(findAgent('a2', crews).crew.slug, 'a2', 'slug는 늘 하나');
  assert.ok(findAgent('nov', crews).none, '일부만 쓴 이름으로는 고르지 않는다(안내만)');
  assert.ok(findAgent('', crews).none);
  assert.ok(findAgent('nova', []).none);
  // 한 에이전트의 slug가 다른 에이전트의 표시 이름이면 고르지 않는다(엉뚱한 해고 방지)
  const clash = [{ slug: 'nova', name: '베가' }, { slug: 'x1', name: 'nova' }];
  assert.deepEqual(findAgent('nova', clash).ambiguous?.map((c) => c.slug), ['nova', 'x1']);
  assert.equal(findAgent('x1', clash).crew.slug, 'x1');
  assert.equal(findAgent('@nova', clash).crew.slug, 'nova', "'@slug'는 slug만 본다");
  // 같은 이름으로 두 번 영입(slug bob·bob-2, 이름 둘 다 bob) — 이름으로는 못 고르지만 '@bob'·'bob-2'로는 고른다(재검수 MEDIUM)
  const twice = [{ slug: 'bob', name: 'bob' }, { slug: 'bob-2', name: 'Bob' }];
  assert.ok(findAgent('bob', twice).ambiguous);
  assert.equal(findAgent('@bob', twice).crew.slug, 'bob');
  assert.equal(findAgent('@BOB', twice).crew.slug, 'bob');
  assert.equal(findAgent('bob-2', twice).crew.slug, 'bob-2');
  assert.ok(findAgent('@bo', twice).none, '@는 일부 일치를 받지 않는다');
  assert.ok(findAgent('@', twice).none);
});

test('fireConfirmed — 그 에이전트의 이름(또는 slug)을 그대로 쳐야 한다', () => {
  const c = { slug: 'nova', name: '노바' };
  assert.equal(fireConfirmed('노바', c), true);
  assert.equal(fireConfirmed('  노바 ', c), true, '앞뒤 공백만 무시');
  assert.equal(fireConfirmed('nova', c), true, 'slug');
  for (const bad of ['', '   ', 'y', 'yes', '노바2', 'NOVA', '노']) assert.equal(fireConfirmed(bad, c), false, `거절: ${JSON.stringify(bad)}`);
  assert.equal(fireConfirmed('nova', { slug: 'nova', name: '' }), true, '이름이 없으면 slug');
  assert.equal(fireConfirmed('nova', null), false);
});

test('ruleText — 빈 줄·제어 문자·방향 문자·( 시작은 거절, 목록 기호와 겹친 공백은 정리', () => {
  assert.deepEqual(ruleText('  보고는   세 줄로 '), { value: '보고는 세 줄로' });
  assert.deepEqual(ruleText('- 목록 기호는 뗀다'), { value: '목록 기호는 뗀다' });
  assert.deepEqual(ruleText('-5도 이하면 알림'), { value: '-5도 이하면 알림' }, '공백 없는 - 는 글자 그대로');
  assert.deepEqual(ruleText('**보고는** 세 줄로'), { value: '**보고는** 세 줄로' }, '굵게 표시 그대로');
  assert.deepEqual(ruleText('줄\n바꿈'), { value: '줄 바꿈' }, '줄바꿈은 한 칸(한 줄 규칙)');
  assert.deepEqual(ruleText(''), { error: 'empty' });
  assert.deepEqual(ruleText('-  '), { error: 'empty' });
  assert.deepEqual(ruleText('(메모)'), { error: 'paren' }, '카드 파서가 안내 문구로 보고 숨기는 줄');
  for (const bad of ['종\x07', 'esc\x1b[2J', 'c1\x9b', '방향\u202e뒤집기', '격리\u2066글자']) assert.deepEqual(ruleText(bad), { error: 'invalid' }, `거절: ${JSON.stringify(bad)}`);
  assert.deepEqual(ruleText('줄\u2028구분'), { value: '줄 구분' }, '줄 구분 문자는 공백처럼 한 칸으로(한 줄 규칙)');
});

// ── 실제 argo 명령(자식 프로세스) — 로컬 모드(로그인 없음) 격리 폴더 ──
const base = await mkdtemp(join(tmpdir(), 'argo-cli-agents-'));
const HOME = join(base, 'home'); const CLIH = join(base, 'cli'); const ROOT = join(base, 'root');
await mkdir(HOME, { recursive: true }); await mkdir(CLIH, { recursive: true });
await writeFile(join(CLIH, 'cli.json'), JSON.stringify({ mode: 'local' }));
const env = { ...process.env, HOME, USERPROFILE: HOME, ARGO_CLI_HOME: CLIH, ARGO_ROOT: ROOT, LANG: 'ko_KR.UTF-8', LC_ALL: 'ko_KR.UTF-8', ARGO_ENC_VAULT: '0', ARGO_MODEL_CATALOG: 'off', ARGO_NATIVE_RUNNERS: 'off', ARGO_SYNC: '0', NO_COLOR: '1' };
for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'ARGO_TENANT_OWNER', 'ARGO_PREFER_LEADER', 'ARGO_NO_LEADER', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) delete env[k];
// stdin은 파이프(터미널 아님) — 스크립트에서 부른 것과 같다
const argo = (args, e = env) => new Promise((resolve) => {
  const c = spawn(process.execPath, [BIN, ...args], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
  c.stdin.end();
  let stdout = ''; let stderr = ''; c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
  const t = setTimeout(() => c.kill(), 60_000); c.on('close', (status) => { clearTimeout(t); resolve({ status, stdout, stderr, out: stdout + stderr }); });
});
const seed = (e, script) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: e, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
const CARD = (name, role, extra = '') => `---\\nname: ${name}\\nrole: ${role}\\nrunner: claude\\n---\\n# ${name} — ${role}\\n\\n## 전문성\\n- 확인\\n${extra}`;
seed(env, `
  const { createCompany, paths } = await import(${mod('workspace.mjs')});
  const { addRoutine } = await import(${mod('routines.mjs')});
  const fs = await import('node:fs/promises');
  await createCompany('loc-co', '로컬 회사', 'captain', null, 'ko');
  await fs.writeFile(paths('loc-co').agents + '/nova.md', '${CARD('노바', '확인', '\\n## 일하는 방식\\n- 짧게 답한다\\n')}');
  await fs.writeFile(paths('loc-co').agents + '/vega.md', '${CARD('베가', '마케터')}');
  await fs.writeFile(paths('loc-co').agents + '/sirius.md', '${CARD('시리우스', '디자이너')}');
  await addRoutine('loc-co', { agentSlug: 'nova', title: '아침 보고', prompt: '보고해', schedule: { type: 'daily', time: '09:00' } });
  await addRoutine('loc-co', { agentSlug: 'nova', title: '저녁 보고', prompt: '보고해', schedule: { type: 'daily', time: '18:00' } });
  await addRoutine('loc-co', { agentSlug: 'vega', title: '베가 보고', prompt: '보고해', schedule: { type: 'daily', time: '10:00' } });`);
const AG = join(ROOT, 'loc-co', 'agents');
const routines = async () => { const j = JSON.parse(await readFile(join(ROOT, 'loc-co', 'routines.json'), 'utf8')); return (j.routines ?? j).map((r) => `${r.agentSlug}:${r.enabled !== false}`); };

test('argo agents·agent — 목록·카드·규칙 번호, 없는 이름은 비슷한 이름 안내(종료 코드 1)', { timeout: 120_000 }, async () => {
  const l = await argo(['agents']);
  assert.equal(l.status, 0, l.out);
  assert.match(l.stdout, /nova {2}노바 — 확인 {2}\[claude\]/);
  assert.match(l.stdout, /vega {2}베가 — 마케터/);
  const s = await argo(['agent', '노바']);
  assert.equal(s.status, 0, s.out);
  assert.match(s.stdout, /노바 \(nova\)\n {2}역할: 확인\n {2}팀: -\n {2}러너: claude · 모델: 기본 모델 · 추론 강도: 기본/);
  assert.match(s.stdout, /일하는 방식 규칙 1개:\n {4}1\. 짧게 답한다/);
  const miss = await argo(['agent', 'nov']);
  assert.equal(miss.status, 1);
  assert.match(miss.stderr, /'nov' 에이전트를 찾을 수 없습니다\. 혹시 이 에이전트인가요\? nova \(노바\)/);
  assert.match(miss.stderr, /argo agents/);
  const noName = await argo(['agent']);
  assert.equal(noName.status, 1); assert.match(noName.stderr, /사용법: argo agent <에이전트>/);
});

test('argo agent <이름> rule add|remove — 카드 화면과 같은 setAgentRules, 잘못된 입력은 카드를 바꾸지 않는다', { timeout: 120_000 }, async () => {
  const before = await readFile(join(AG, 'vega.md'), 'utf8');
  const add = await argo(['agent', 'vega', 'rule', 'add', '보고는', '세', '줄로']);
  assert.equal(add.status, 0, add.out);
  assert.match(add.stdout, /베가의 일하는 방식에 규칙을 더했습니다[\s\S]*1\. 보고는 세 줄로/);
  const md = await readFile(join(AG, 'vega.md'), 'utf8');
  assert.match(md, /## 일하는 방식\n- 보고는 세 줄로/, '카드 본문에 저장');
  assert.match(md, /^---\nname: 베가\nrole: 마케터\nrunner: claude\n---/, 'frontmatter는 그대로');
  assert.match(md, /## 전문성\n- 확인/, '다른 절은 그대로');
  assert.notEqual(md, before);
  const second = await argo(['agent', 'vega', 'rule', 'add', '숫자는 근거와 함께']);
  assert.equal(second.status, 0, second.out);
  for (const [args, re] of [
    [['agent', 'vega', 'rule', 'add', '보고는 세 줄로'], /이미 있는 규칙/],
    [['agent', 'vega', 'rule', 'add', '(메모)'], /'\('로 시작할 수 없습니다/],
    [['agent', 'vega', 'rule', 'add', '종\x07'], /제어 문자/],
    [['agent', 'vega', 'rule', 'add'], /사용법: argo agent <에이전트> rule add/],
    [['agent', 'vega', 'rule', 'remove', '9'], /규칙 번호가 맞지 않습니다: 9 — 1부터 2 사이/],
    [['agent', 'vega', 'rule', 'remove', 'x'], /규칙 번호가 맞지 않습니다/],
    [['agent', 'vega', 'rule', 'edit', '1'], /사용법/],
    [['agent', 'vega', 'oops'], /사용법/],
    [['agent', 'nobody', 'rule', 'add', '규칙'], /'nobody' 에이전트를 찾을 수 없습니다/],
  ]) {
    const snap = await readFile(join(AG, 'vega.md'), 'utf8');
    const r = await argo(args);
    assert.equal(r.status, 1, `${args.join(' ')} → 종료 코드 1: ${r.out}`);
    assert.match(r.stderr, re, args.join(' '));
    assert.equal(await readFile(join(AG, 'vega.md'), 'utf8'), snap, `${args.join(' ')} — 카드를 바꾸지 않는다`);
  }
  const rm = await argo(['agent', 'vega', 'rule', 'remove', '1']);
  assert.equal(rm.status, 0, rm.out);
  assert.match(rm.stdout, /베가의 규칙을 지웠습니다: 보고는 세 줄로[\s\S]*1\. 숫자는 근거와 함께/);
  assert.match(await readFile(join(AG, 'vega.md'), 'utf8'), /## 일하는 방식\n- 숫자는 근거와 함께\n/);
});

test('argo fire — 스크립트(터미널 아님)는 --yes 없이 거절, 없는 이름은 안내, --yes면 보관함으로 옮기고 목록에서 빠지며 루틴이 꺼진다', { timeout: 120_000 }, async () => {
  const refuse = await argo(['fire', 'nova']);
  assert.equal(refuse.status, 1);
  assert.match(refuse.stderr, /확인이 필요합니다[\s\S]*argo fire nova --yes/);
  assert.ok(existsSync(join(AG, 'nova.md')), '--yes 없이는 카드가 그대로');
  assert.deepEqual(await routines(), ['nova:true', 'nova:true', 'vega:true'], '루틴도 그대로');
  const miss = await argo(['fire', 'nov', '--yes']);
  assert.equal(miss.status, 1);
  assert.match(miss.stderr, /'nov' 에이전트를 찾을 수 없습니다\. 혹시 이 에이전트인가요\? nova \(노바\)/, '없는 이름 — 비슷한 이름');
  assert.ok(existsSync(join(AG, 'nova.md')));
  const usage = await argo(['fire', '--yes']);
  assert.equal(usage.status, 1); assert.match(usage.stderr, /사용법: argo fire <에이전트>/);
  // 마지막으로 고른 에이전트 기억(cli.json crews)이 해고한 에이전트를 가리키면 지운다
  await writeFile(join(CLIH, 'cli.json'), JSON.stringify({ mode: 'local', crews: { 'loc-co': 'nova' } }));
  const ok = await argo(['fire', '노바', '--yes']);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.stdout, /해고했습니다: 노바\(nova\) — 카드는 지우지 않고 보관함\(agents\/\.archive\)으로 옮겼습니다\./);
  assert.match(ok.stdout, /이 에이전트의 루틴 2개를 껐습니다\(지우지 않았습니다\)\./);
  assert.doesNotMatch(ok.out, /동기화로 반영/, '로컬 모드에는 동기화 안내가 없다');
  assert.ok(!existsSync(join(AG, 'nova.md')), '살아 있는 카드에서 빠짐');
  const archived = await readdir(join(AG, '.archive'));
  assert.equal(archived.filter((f) => /^\d+-nova\.md$/.test(f)).length, 1, `보관함에 옮김: ${archived}`);
  assert.match(await readFile(join(AG, '.archive', archived.find((f) => f.endsWith('-nova.md'))), 'utf8'), /name: 노바[\s\S]*짧게 답한다/, '카드 내용 그대로');
  assert.deepEqual(await routines(), ['nova:false', 'nova:false', 'vega:true'], '그 에이전트 루틴만 끄고 지우지 않는다');
  assert.equal(JSON.parse(await readFile(join(CLIH, 'cli.json'), 'utf8')).crews?.['loc-co'], undefined, '고른 에이전트 기억을 지운다');
  const l = await argo(['agents']);
  assert.doesNotMatch(l.stdout, /nova/, '목록에서 빠짐');
  const again = await argo(['fire', 'nova', '--yes']);
  assert.equal(again.status, 1, '이미 해고한 에이전트');
  assert.match(again.stderr, /'nova' 에이전트를 찾을 수 없습니다/);
});

test('같은 이름으로 두 번 영입한 에이전트 — 이름으로는 고르지 않고 @slug로 안내, @slug로 해고', { timeout: 120_000 }, async () => {
  seed(env, `
    const { paths } = await import(${mod('workspace.mjs')});
    const fs = await import('node:fs/promises');
    await fs.writeFile(paths('loc-co').agents + '/bob.md', '${CARD('bob', '하나')}');
    await fs.writeFile(paths('loc-co').agents + '/bob-2.md', '${CARD('bob', '둘')}');`);
  const amb = await argo(['fire', 'bob', '--yes']);
  assert.equal(amb.status, 1);
  assert.match(amb.stderr, /'bob'\(이\)라는 이름이 여러 에이전트에 걸립니다[^\n]*@bob, @bob-2 \(bob\)/);
  assert.ok(existsSync(join(AG, 'bob.md')) && existsSync(join(AG, 'bob-2.md')), '아무도 해고하지 않는다');
  const need = await argo(['fire', '@bob']);
  assert.equal(need.status, 1); assert.match(need.stderr, /argo fire @bob --yes/, '다시 칠 명령도 @slug');
  const ok = await argo(['fire', '@bob', '--yes']);
  assert.equal(ok.status, 0, ok.out);
  assert.ok(!existsSync(join(AG, 'bob.md')) && existsSync(join(AG, 'bob-2.md')), 'bob만 해고');
  const rest = await argo(['fire', 'bob-2', '--yes']);
  assert.equal(rest.status, 0, rest.out);
});

test('영어 — 같은 경로가 영어 문구로(ko·en 둘 다)', { timeout: 120_000 }, async () => {
  const en = { ...env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  const refuse = await argo(['fire', 'vega'], en);
  assert.equal(refuse.status, 1); assert.match(refuse.stderr, /needs confirmation[\s\S]*argo fire vega --yes/);
  const s = await argo(['agent', 'vega'], en);
  assert.match(s.stdout, /Role: 마케터\n {2}Team: -\n {2}Runner: claude · Model: default model · Effort: default/);
  assert.match(s.stdout, /Working rules \(1\):/);
  const miss = await argo(['agent', 'veg'], en);
  assert.match(miss.stderr, /No agent named 'veg'\. Did you mean: vega \(베가\)\?/);
  const ok = await argo(['fire', 'vega', '--yes'], en);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.stdout, /Fired: 베가 \(vega\) — the card wasn't deleted; it moved to the archive \(agents\/\.archive\)\./);
  assert.match(ok.stdout, /Turned off 1 routine\(s\) of this agent \(not deleted\)\./);
  const help = await argo(['help'], en);
  assert.match(help.stdout, /agents\|agent <agent> \[rule add <rule>\|rule remove <number>\]\|fire <agent> \[--yes\]/);
});

// 가짜 Supabase — 받은 요청을 적어 둔다. 토큰 갱신(auth/v1/token)은 받기만 하고 답하지 않는다(갱신 도중 끊김 재현), msgr_crews 분리 PATCH는 바뀐 행 하나로 답한다
const sbReqs = [];
const sb = http.createServer((req, res) => {
  let b = ''; req.setEncoding('utf8'); req.on('data', (c) => (b += c)); req.on('end', () => {
    sbReqs.push({ method: req.method, url: req.url, body: b });
    if (req.url.startsWith('/auth/v1/token')) return; // 답하지 않는다 — 이 길을 타면 상한·종료 사이에 회전이 끊긴다
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.method === 'PATCH' && req.url.startsWith('/rest/v1/msgr_crews') ? '[{"id":"row-1"}]' : '[]');
  });
});
await new Promise((r) => sb.listen(0, '127.0.0.1', r));
after(() => sb.close());
const SB = `http://127.0.0.1:${sb.address().port}`;

async function acctEnv(tag, expiresInSec) {
  const b2 = await mkdtemp(join(tmpdir(), `argo-cli-agents-${tag}-`));
  const e2 = { ...env, HOME: join(b2, 'home'), USERPROFILE: join(b2, 'home'), ARGO_CLI_HOME: join(b2, 'cli'), ARGO_ROOT: join(b2, 'root'), NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-fake' };
  await mkdir(e2.HOME, { recursive: true }); await mkdir(e2.ARGO_CLI_HOME, { recursive: true });
  await writeFile(join(e2.ARGO_CLI_HOME, 'cli.json'), JSON.stringify({ mode: 'account' }));
  // 비동기 시드 — 기기 세션 저장이 로그인 기기 등록(msgr2_device_register)을 이 가짜 서버로 보낸다. spawnSync면 이 프로세스가 막혀 그 요청이 시험 구간으로 밀린다
  await seedAsync(e2, `
    const { saveDeviceSession } = await import(${mod('devicesession.mjs')});
    const { createCompany, paths } = await import(${mod('workspace.mjs')});
    const fs = await import('node:fs/promises');
    await saveDeviceSession({ url: ${JSON.stringify(SB)}, anonKey: 'anon-fake', session: { access_token: 'acc-${tag}', refresh_token: 'ref-${tag}', expires_at: Math.floor(Date.now() / 1000) + ${expiresInSec}, user: { id: 'u-ag', email: 'ag@example.invalid' } } });
    await createCompany('acct-co', '계정 회사', 'captain', 'u-ag', 'ko');
    await fs.writeFile(paths('acct-co').agents + '/nova.md', '${CARD('노바', '확인')}');`);
  return e2;
}
async function seedAsync(e, script) {
  const r = await new Promise((resolve) => { const c = spawn(process.execPath, ['--input-type=module', '-e', script], { env: e }); let err = ''; c.stderr.on('data', (d) => (err += d)); c.on('close', (status) => resolve({ status, err })); });
  assert.equal(r.status, 0, r.err);
}
const sessionFile = async (e2) => readFile(join(e2.ARGO_ROOT, '.device-session.json'), 'utf8');

test('계정 모드 — 해고 뒤 메신저 파견 행 분리(앱 해고 라우트와 같은 detachFiredCrew)와 다른 기기 동기화 안내', { timeout: 120_000 }, async () => {
  const e2 = await acctEnv('acct', 3600);
  sbReqs.length = 0;
  const t0 = Date.now();
  const r = await argo(['fire', 'nova', '--yes'], e2);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /해고했습니다: 노바\(nova\)/);
  assert.match(r.stdout, /다른 기기에는 동기화로 반영됩니다/);
  assert.ok(Date.now() - t0 < 20_000, `걸린 시간 ${Date.now() - t0}ms`);
  const patch = sbReqs.find((x) => x.method === 'PATCH' && x.url.startsWith('/rest/v1/msgr_crews'));
  assert.ok(patch, `분리 요청이 갔다: ${JSON.stringify(sbReqs.map((x) => `${x.method} ${x.url}`))}`);
  assert.match(decodeURIComponent(patch.url), /owner_user_id=eq\.u-ag.*ws_id=eq\.acct-co.*slug=eq\.nova/);
  assert.deepEqual(JSON.parse(patch.body), { status: 'detached' });
  assert.ok(!sbReqs.some((x) => x.url.startsWith('/auth/v1/token')), '토큰을 회전하지 않는다');
  assert.ok(!existsSync(join(e2.ARGO_ROOT, 'acct-co', 'agents', 'nova.md')));
});

test('계정 모드 — 토큰 만료가 가까우면 분리를 건너뛰고 해고만 한다(토큰 회전 0 — 회전 도중 끊겨 로그인이 풀리지 않게)', { timeout: 120_000 }, async () => {
  const e2 = await acctEnv('near', 30); // 만료 30초 전 — 회전하는 세션 경로였다면 갱신 요청을 보냈다(분리 검수 MEDIUM 재현)
  const before = await sessionFile(e2);
  sbReqs.length = 0;
  const r = await argo(['fire', 'nova', '--yes'], e2);
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /해고했습니다: 노바\(nova\)/);
  assert.deepEqual(sbReqs.map((x) => `${x.method} ${x.url}`), [], '요청 0 — 갱신도 분리도 보내지 않는다(다음 미러가 처리)');
  assert.equal(await sessionFile(e2), before, '기기 세션 파일 그대로');
  assert.ok(!existsSync(join(e2.ARGO_ROOT, 'acct-co', 'agents', 'nova.md')));
  // 로그인 없으면 안내(종료 코드 1)
  const e3 = { ...e2, ARGO_ROOT: join(e2.ARGO_CLI_HOME, 'root-none'), ARGO_CLI_HOME: join(e2.ARGO_CLI_HOME, 'cli-none') };
  await mkdir(e3.ARGO_CLI_HOME, { recursive: true }); await writeFile(join(e3.ARGO_CLI_HOME, 'cli.json'), JSON.stringify({ mode: 'account' }));
  const nl = await argo(['fire', 'nova', '--yes'], e3);
  assert.equal(nl.status, 1); assert.match(nl.stderr, /argo login/);
});

// ── 대화 화면 /fire — 진짜 터미널(가상 pty). 지금 대화 상대를 해고하면 남은 에이전트로 바꾼다(cli-repl.test.mjs와 같은 운전기) ──
const hasPy = process.platform !== 'win32' && spawnSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }).status === 0;
const DRIVER = `
import pty, os, sys, time, select, json, re
steps = json.loads(sys.argv[2]); pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:2] + [sys.argv[3]])
def rd(t, until=None):
    out=b''; end=time.time()+t
    while time.time()<end:
        r,_,_=select.select([fd],[],[],0.1)
        if r:
            try: out+=os.read(fd,65536)
            except OSError: break
        if until and until in re.sub(r'\\x1b\\[[0-9;]*[A-Za-z]', '', out.decode(errors='replace')).replace('\\r', ''): break
    return out.decode(errors='replace')
res=[{'label':'boot','out':rd(40, '\\u203a ')}]
for s in steps:
    try: os.write(fd, s['keys'].encode())
    except OSError: res.append({'label':s['label'],'out':'<<process gone>>'}); continue
    res.append({'label':s['label'],'out':rd(s.get('wait',3), s.get('until'))})
alive = os.waitpid(pid, os.WNOHANG)[0] == 0
if alive: os.kill(pid, 9); os.waitpid(pid, 0)
print(json.dumps({'res':res,'alive':alive}))
`;

test('대화 화면 /fire — 이름이 틀리면 그대로, 맞으면 해고하고 지금 대화 상대였으면 남은 에이전트로 바꾼다', { skip: !hasPy && 'python3 pty 필요(맥·리눅스)', timeout: 120_000 }, async () => {
  const b3 = await mkdtemp(join(tmpdir(), 'argo-cli-agents-repl-'));
  const e3 = { ...env, HOME: join(b3, 'home'), USERPROFILE: join(b3, 'home'), ARGO_CLI_HOME: join(b3, 'cli'), ARGO_ROOT: join(b3, 'root') };
  await mkdir(e3.HOME, { recursive: true }); await mkdir(e3.ARGO_CLI_HOME, { recursive: true });
  await writeFile(join(e3.ARGO_CLI_HOME, 'cli.json'), JSON.stringify({ mode: 'local', crews: { 'repl-co': 'nova' } }));
  seed(e3, `
    const { createCompany, paths } = await import(${mod('workspace.mjs')});
    const fs = await import('node:fs/promises');
    await createCompany('repl-co', '대화 회사', 'captain', null, 'ko');
    await fs.writeFile(paths('repl-co').agents + '/nova.md', '${CARD('노바', '확인')}');
    await fs.writeFile(paths('repl-co').agents + '/vega.md', '${CARD('베가', '마케터')}');`);
  const steps = [
    { label: 'help', keys: '/help\r', until: '입력 중이면 지우기' },
    { label: 'noarg', keys: '/fire\r', until: '사용법' },
    { label: 'ask', keys: '/fire nova\r', until: '입력하세요' },
    { label: 'wrong', keys: 'nova2\r', until: '해고하지 않았습니다' },
    { label: 'ask2', keys: '/fire nova\r', until: '입력하세요' },
    { label: 'right', keys: '노바\r', wait: 10, until: '대화 상대' },
    { label: 'exit', keys: 'exit\r', wait: 5 },
  ];
  const r = await new Promise((resolve) => {
    const c = spawn('python3', ['-c', DRIVER, process.execPath, JSON.stringify(steps), BIN], { env: e3 });
    let o = ''; let e = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (e += d));
    c.on('close', () => resolve({ o, e }));
  });
  assert.ok(r.o.trim(), `pty 운전기 출력 없음: ${r.e.slice(-800)}`);
  const { res, alive } = JSON.parse(r.o.trim().split('\n').pop() || '{}');
  const out = Object.fromEntries(res.map((x) => [x.label, x.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '')]));
  assert.match(out.boot, /대화 상대: 노바/, '마지막으로 고른 에이전트와 시작');
  assert.match(out.help, /\/fire <이름> +에이전트 해고\(이름을 다시 쳐서 확인\)/);
  assert.match(out.noarg, /사용법: \/fire <에이전트>/);
  assert.match(out.ask, /노바\(nova\)를 해고합니다 — 카드는 지우지 않고 보관함\(agents\/\.archive\)으로 옮기고, 이 에이전트의 루틴은 끕니다/);
  assert.match(out.wrong, /이름이 맞지 않아 해고하지 않았습니다/);
  assert.match(out.right, /해고했습니다: 노바\(nova\)[\s\S]*지금 대화하던 에이전트를 해고했습니다\.[\s\S]*대화 상대: 베가/, '남은 한 명으로 바꾼다');
  assert.equal(alive, false, 'exit로 나갔다');
  const ag = join(e3.ARGO_ROOT, 'repl-co', 'agents');
  assert.ok(!existsSync(join(ag, 'nova.md')) && existsSync(join(ag, 'vega.md')));
  assert.equal((await readdir(join(ag, '.archive'))).filter((f) => f.endsWith('-nova.md')).length, 1, '틀린 이름 뒤에는 해고하지 않았고, 맞은 뒤 한 번만');
  assert.equal(JSON.parse(await readFile(join(e3.ARGO_CLI_HOME, 'cli.json'), 'utf8')).crews?.['repl-co'], 'vega', '바뀐 대화 상대를 기억');
});
