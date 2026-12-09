// 설정 › 커넥터 › 브라우저 — ego lite·Aside가 이 컴퓨터에 준비됐는지(유건 2026-12-09 「커넥터에 어사이드 이고라이트까지 추가해줘」).
// 판정은 에이미 src/main/browser/choice.ts(origin/main 4a3811da)의 ego()·aside()를 그대로 옮겼다: 운영체제 조건, 앱 위치(/Applications·~/Applications),
// 명령줄 도구(ego-browser --version · aside account list의 "signed in"). 설치·연결(다운로드·로그인)은 이 PR에 없다 — 보기만 한다.
// 바깥(파일·명령·OS)은 전부 host로 들어와 시험이 실제 설치 없이 돈다.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, delimiter } from 'node:path';

export const EGO = Object.freeze({ app: 'ego lite.app', cli: 'ego-browser' });
export const ASIDE = Object.freeze({ app: 'Aside.app', cli: 'aside', site: 'aside.com/download' });
const say = (lang, ko, en) => (lang === 'en' ? en : ko);

/** 기본 host — 실제 파일·명령. which는 PATH를 직접 훑는다(셸 없음). */
export function defaultBrowserHost() {
  const run = (file, args, { timeout = 5000 } = {}) => new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 256 * 1024 }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(out ?? ''), err: String(errOut ?? '') }));
  });
  return {
    platform: process.platform,
    home: homedir(),
    exists: (p) => access(p).then(() => true, () => false),
    async which(cmd) {
      const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
      for (const dir of String(process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
        for (const e of exts) { const p = join(dir, cmd + e); if (await access(p).then(() => true, () => false)) return p; }
      }
      return undefined;
    },
    run,
    providerEnv: process.env.ARGO_BROWSER_PROVIDER ?? '',
  };
}

async function appPath(h, app) {
  for (const p of [`/Applications/${app}`, `${h.home}/Applications/${app}`]) if (await h.exists(p)) return p;
  return undefined;
}

/** ego lite — 맥 전용. ready = ego-browser 명령이 답한다. */
export async function egoState(h, lang = 'ko') {
  if (h.platform !== 'darwin') return { id: 'ego-lite', state: 'unsupported', why: say(lang, 'ego lite는 맥에서만 쓸 수 있어요.', 'ego lite runs on macOS only.') };
  const app = await appPath(h, EGO.app);
  if (!app) return { id: 'ego-lite', state: 'missing', why: say(lang, '이 맥에 ego lite가 없어요.', 'ego lite is not on this Mac.') };
  const cli = await h.which(EGO.cli);
  const answers = cli ? (await h.run(cli, ['--version'], { timeout: 5000 }).catch(() => null))?.code === 0 : false;
  if (!answers) return { id: 'ego-lite', state: 'installed-needs-link', why: say(lang, 'ego lite를 한 번 열어 처음 설정을 마쳐 주세요(ego-browser 명령이 아직 없어요).', 'Open ego lite once and finish its first-run setup (the ego-browser command is not there yet).') };
  return { id: 'ego-lite', state: 'ready' };
}

/** Aside — 맥·윈도우. ready = aside 명령이 있고 로그인돼 있다. */
export async function asideState(h, lang = 'ko') {
  if (h.platform !== 'darwin' && h.platform !== 'win32') return { id: 'aside', state: 'unsupported', why: say(lang, 'Aside는 맥과 윈도우에서만 쓸 수 있어요.', 'Aside runs on macOS and Windows only.') };
  const app = h.platform === 'darwin' ? await appPath(h, ASIDE.app) : undefined;
  const cli = await h.which(ASIDE.cli);
  if (!app && !cli) return { id: 'aside', state: 'missing', why: say(lang, `이 기기에 Aside가 없어요. ${ASIDE.site}에서 설치해 주세요.`, `Aside is not on this device. Install it from ${ASIDE.site}.`) };
  if (!cli) return { id: 'aside', state: 'installed-needs-link', why: say(lang, 'Aside 명령줄 도구(aside)가 없어요. Aside 설정에서 CLI를 설치해 주세요.', 'The Aside command-line tool (aside) is missing. Install the CLI from Aside settings.') };
  const acc = await h.run(cli, ['account', 'list'], { timeout: 8000 }).catch(() => null);
  if (!acc || acc.code !== 0 || !/signed in/i.test(acc.out)) return { id: 'aside', state: 'installed-needs-link', why: say(lang, 'Aside에 로그인되지 않았어요. 터미널에서 aside login으로 로그인해 주세요.', 'Aside is not signed in. Sign in with aside login in a terminal.') };
  return { id: 'aside', state: 'ready' };
}

/** 목록 — inUse = 아르고 브라우저 도구가 지금 이 브라우저를 쓰는가. 아르고는 ARGO_BROWSER_PROVIDER=ego일 때만 ego를 쓰고(engine/browser-tools.mjs), Aside 구동기는 없다. */
export async function browserChoices(h = defaultBrowserHost(), lang = 'ko') {
  const ego = await egoState(h, lang);
  const aside = await asideState(h, lang);
  return [
    { ...ego, ...(ego.state === 'ready' && h.providerEnv === 'ego' ? { inUse: true } : {}) },
    aside,
  ];
}
