// 비밀 값 입력 창(provider) — 값을 받는 길을 갈아 끼울 수 있게 한 자리(리드 결정 2026-12-09: 입력 경로는 유건님 결정 대기).
// 값은 이 창에서 서버 프로세스로 곧장 오고(자식 프로세스의 표준 출력 파이프), 대화·스레드·에이전트 맥락·HTTP 응답을 지나지 않는다.
//
// provider 'native'(기본·권장): 이 컴퓨터의 운영체제 입력 창. 지금은 macOS만 — osascript(JXA) `display dialog … hidden answer`.
//   제목·설명 글은 명령줄 인자(argv)로만 넘기고 스크립트 글에 끼워 넣지 않는다(따옴표 주입 차단). 값은 표준 출력 한 줄로만 돌아온다.
//   윈도우·리눅스·다중 사용자 호스팅(ARGO_TENANT_OWNER)·원격 서버에서는 available=false — 창이 사용자 화면이 아닌 곳에 뜨기 때문이다.
// provider 'lean-key': 만들지 않았다. lean-key는 값을 다른 프로그램에 돌려주는 명령이 없고(설계상 읽기 명령 없음), 키체인 배달은
//   "root 소유 위치·hardened runtime 서명·셸/노드 같은 실행기 불가" 실행 파일만 읽게 하는데 아르고 서버는 노드 사이드카(/Applications/Argo.app/Contents/MacOS/node,
//   사용자 소유·실행기)라 조건을 못 맞춘다 — 조건을 낮추지 않는 한 값이 아르고에 닿을 길이 없다(PR 본문 근거).
// 시험은 setSecretInputProvider로 가짜 provider를 끼운다 — 이 맥에서 실제 창을 띄우지 않는다(맥 two 보이는 시험 창 금지).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const OSASCRIPT = '/usr/bin/osascript';
export const SECRET_INPUT_TIMEOUT_MS = 5 * 60_000;
const GAVE_UP = '__ARGO_GAVE_UP__';

// JXA — argv: [제목, 설명, 확인 단추, 취소 단추, 초]. 취소는 오류 -128로 끝난다(종료 코드 1).
const JXA = `function run(argv) {
  var app = Application.currentApplication();
  app.includeStandardAdditions = true;
  app.activate();
  var r = app.displayDialog(argv[1], { withTitle: argv[0], defaultAnswer: '', hiddenAnswer: true, buttons: [argv[3], argv[2]], defaultButton: argv[2], cancelButton: argv[3], givingUpAfter: Number(argv[4]) || 300, withIcon: 'note' });
  if (r.gaveUp) return '__ARGO_GAVE_UP__';
  return r.textReturned;
}`;

/** 입력 창 글(순수) — 이름·라벨·요청한 에이전트의 이유. 에이전트가 쓴 글은 "에이전트 설명"으로 표시하고 줄인다(창을 빌린 낚시 문구 방지). */
export function dialogText({ name, label = '', agentName = '', why = '', mode = 'add', lang = 'ko' }) {
  const en = lang === 'en';
  const clean = (s, n) => String(s ?? '').replace(/[\r\n\t\x00-\x1f]+/g, ' ').trim().slice(0, n);
  const lines = [
    en ? `Enter the value for ${name}.` : `${name} 값을 넣어 주세요.`,
    ...(clean(label, 120) ? [en ? `What it is: ${clean(label, 120)}` : `설명: ${clean(label, 120)}`] : []),
    ...(clean(agentName, 60) ? [en ? `Requested by agent ${clean(agentName, 60)}${clean(why, 160) ? ` — agent's note: "${clean(why, 160)}"` : ''}` : `요청한 에이전트: ${clean(agentName, 60)}${clean(why, 160) ? ` — 에이전트 설명: 「${clean(why, 160)}」` : ''}`] : []),
    en ? 'The value is encrypted on this computer and given to agents only as an environment variable. It never appears in chat.' : '값은 이 컴퓨터에 암호화해 저장하고, 에이전트에게는 환경 변수로만 줍니다. 대화에는 나오지 않습니다.',
  ];
  return {
    title: en ? (mode === 'replace' ? `Argo — replace ${name}` : `Argo — secret ${name}`) : (mode === 'replace' ? `Argo — ${name} 값 바꾸기` : `Argo — 비밀 값 ${name}`),
    message: lines.join('\n\n'),
    ok: en ? 'Save' : '저장',
    cancel: en ? 'Cancel' : '취소',
  };
}

/** osascript 인자(순수) — 시험이 값·스크립트 주입 여부를 대조한다. */
export function nativeDialogArgs(text, timeoutMs = SECRET_INPUT_TIMEOUT_MS) {
  return ['-l', 'JavaScript', '-e', JXA, text.title, text.message, text.ok, text.cancel, String(Math.max(10, Math.round(timeoutMs / 1000)))];
}

/** osascript 결과 해석(순수) — { result, value? }. 값은 끝 줄바꿈만 뗀다. */
export function parseDialogOutcome(err, stdout) {
  if (err) {
    const msg = `${err?.message ?? ''} ${err?.stderr ?? ''}`;
    if (/-128|User canceled|사용자가 취소/i.test(msg)) return { result: 'cancelled' };
    if (err?.killed || err?.signal) return { result: 'cancelled', why: 'timeout' };
    return { result: 'failed', why: 'dialog_error' };
  }
  const out = String(stdout ?? '').replace(/\r?\n$/, '');
  if (out === GAVE_UP) return { result: 'cancelled', why: 'timeout' };
  if (!out.trim()) return { result: 'cancelled', why: 'empty' };
  return { result: 'saved', value: out };
}

export const nativeProvider = {
  id: 'native',
  available() {
    if (process.env.ARGO_SECRET_INPUT === 'off') return { ok: false, why: 'disabled' };
    if (process.env.ARGO_TENANT_OWNER) return { ok: false, why: 'hosted' }; // 다중 사용자 호스팅 — 창이 서버에 뜬다
    if (process.platform !== 'darwin') return { ok: false, why: 'unsupported_os' };
    if (!existsSync(OSASCRIPT)) return { ok: false, why: 'no_dialog' };
    return { ok: true };
  },
  /** 창을 띄우고 기다린다 → { result:'saved'|'cancelled'|'failed', value? }. 값은 호출부(저장)만 받는다. */
  ask(opts, { signal, timeoutMs = SECRET_INPUT_TIMEOUT_MS, exec = execFile } = {}) {
    const text = dialogText(opts);
    return new Promise((resolve) => {
      const child = exec(OSASCRIPT, nativeDialogArgs(text, timeoutMs), { timeout: timeoutMs + 15_000, maxBuffer: 64 * 1024, windowsHide: true, ...(signal ? { signal } : {}) },
        (err, stdout) => resolve(parseDialogOutcome(err, stdout)));
      child?.stdin?.end?.();
    });
  },
};

let current = nativeProvider;
/** 시험용 이음매 — 가짜 provider(available·ask)를 끼운다. null = 기본으로 되돌림. */
export function setSecretInputProvider(p) { current = p ?? nativeProvider; }
export const secretInputProvider = () => current;

/** 창은 한 번에 하나 — 두 번째 요청은 앞 창이 닫힐 때까지 기다린다(사용자 화면에 창이 겹쳐 뜨지 않게). */
let queue = Promise.resolve();
export function askSecretValue(opts, ctl = {}) {
  const run = queue.then(() => current.ask(opts, ctl)).catch(() => ({ result: 'failed', why: 'dialog_error' }));
  queue = run.then(() => {}, () => {});
  return run;
}
