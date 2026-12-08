// 메일 보내기(send·draftSend)·영구 삭제(purge) 1회용 확인 — 사람이 확인한 바로 그 내용만 한 번 실행된다(2026-12-09 팀장 결정, 보안 검수 중간 3 후속).
//
// 흐름(화면 왕복 1회 추가): ① POST email/confirm { op, account, ...그 op의 본문 } → 서버가 본문의 digest를 계산하고 nonce·만료(2분)를 발급
//   ② 사람 확인 ③ send/draftSend/purge 본문에 confirmation: { nonce, sig | token }를 실어 보낸다 → 서버가 digest를 다시 계산해 맞을 때만 한 번 쓴다.
// 두 방식:
//  - native(데스크톱 앱이 띄운 서버 — env ARGO_CONFIRM_PUBKEY가 있다): 앱(Rust, src-tauri/src/mail_confirm.rs)이 OS 확인 창을 띄우고, 사람이 누르면
//    앱 메모리에만 있는 Ed25519 비밀 키로 서명한다. 서버는 공개 키로 검증한다. 에이전트(같은 OS 계정의 사이드카 자식)는 앱 메모리·웹뷰 IPC에 닿지 않아
//    서명을 만들 수 없다 — 서버 HTTP를 흉내 내도 보내지 못한다. 이 방식에서는 서버 토큰을 받지 않는다.
//  - server(브라우저·상주 서버·개발 — 공개 키 없음): 서버가 HMAC 토큰을 바로 준다. 바인딩(1회·2분·op·계정·내용)은 같지만, agent-peer를 넘은 에이전트는
//    confirm을 먼저 부르면 토큰을 얻는다 — 이 방식의 막는 힘은 agent-peer(방지턱) + 두 단계 왕복뿐이다(PR에 적음).
// 상태는 프로세스 메모리(발급 200개까지, 2분) — 서버를 다시 켜면 진행 중 확인은 사라지고 다시 확인하면 된다. 파일·DB 쓰기 0.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as edVerify } from 'node:crypto';
import { GoogleError } from './google-account.mjs';

export const CONFIRM_OPS = Object.freeze(['send', 'draftSend', 'purge']);
export const CONFIRM_TTL_MS = 120_000;
const MAX_PENDING = 200;
const HMAC_KEY = randomBytes(32); // 서버 토큰 서명 — 프로세스마다 새로(파일에 두지 않는다)
const pending = new Map(); // nonce → { ws, op, account, digest, exp }
const used = new Map();    // nonce → exp(쓴 것 — 「이미 썼다」를 알려 주려고 만료까지만)
const cerr = (code, status) => new GoogleError(code, status);

let nowFn = () => Date.now();
/** 시험 전용 — 시계 바꾸기(인자 없으면 원래대로) */
export function _setConfirmClock(fn = null) { nowFn = fn ?? (() => Date.now()); }
export function _confirmReset() { pending.clear(); used.clear(); }

const sha = (s) => createHash('sha256').update(s).digest('hex');
const s = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const sortedIds = (v) => (Array.isArray(v) ? [...new Set(v.map(String))].sort() : null);

/** 확인이 묶이는 내용(순수) — 서버가 실제로 쓰는 칸만. 첨부는 이름·형식·데이터 해시. 같은 본문이면 같은 값, 한 글자라도 바뀌면 다른 값 */
export function confirmDigest(op, account, body = {}) {
  let canon;
  if (op === 'send') {
    canon = { v: 1, op, account: s(account), to: s(body.to), cc: s(body.cc), subject: s(body.subject), text: s(body.text), html: s(body.html),
      threadId: s(body.threadId), inReplyTo: s(body.inReplyTo), references: s(body.references), draftId: s(body.draftId),
      attachments: (Array.isArray(body.attachments) ? body.attachments : []).map((a) => ({ name: s(a?.name), type: s(a?.type), data: sha(s(a?.data)) })),
      carry: body.carry && typeof body.carry === 'object' ? { id: s(body.carry.id), from: s(body.carry.from) } : null,
      keep: Array.isArray(body.keep) ? body.keep.map((k) => ({ name: s(k?.name), size: Number(k?.size) || 0 })) : null };
  } else if (op === 'draftSend') {
    canon = { v: 1, op, account: s(account), draftId: s(body.draftId) };
  } else if (op === 'purge') {
    canon = { v: 1, op, account: s(account), ids: sortedIds(body.ids), keep: sortedIds(body.keep) };
  } else throw cerr('input', 400);
  return sha(JSON.stringify(canon));
}

/** 서명·토큰 대상 줄 — 앱(Rust mail_confirm::message)과 같은 모양 */
export const confirmMessage = (nonce, op, account, digest, exp) => `argo-mail-confirm.v1\n${nonce}\n${op}\n${account}\n${digest}\n${exp}`;

/** 지금 방식 — 앱이 준 공개 키가 있으면 native */
function nativeKey() {
  const hex = String(process.env.ARGO_CONFIRM_PUBKEY ?? '').trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  try { return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' }); } catch { return null; }
}
export const confirmMode = () => (nativeKey() ? 'native' : 'server');
const hmac = (msg) => createHmac('sha256', HMAC_KEY).update(msg).digest('hex');

function sweep(now) {
  for (const [n, e] of pending) if (e.exp <= now) pending.delete(n);
  for (const [n, exp] of used) if (exp <= now) used.delete(n);
}

/** 확인 발급 — { nonce, op, account, digest, exp, mode, token? }. 계정 확인은 호출부(mail.mjs) 몫 */
export function issueConfirm(ws, op, account, body, { title = '', text = '' } = {}) {
  if (!CONFIRM_OPS.includes(op)) throw cerr('input', 400);
  const now = nowFn();
  sweep(now);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value); // 가장 오래된 것부터
  const nonce = randomBytes(18).toString('base64url');
  const digest = confirmDigest(op, account, body);
  const exp = now + CONFIRM_TTL_MS;
  pending.set(nonce, { ws, op, account: s(account), digest, exp, title: s(title), text: s(text) });
  const mode = confirmMode();
  return { nonce, op, account: s(account), digest, exp, mode, ...(mode === 'server' ? { token: hmac(confirmMessage(nonce, op, s(account), digest, exp)) } : {}) };
}

/** 확인 창 글 — 앱(Rust)이 nonce로 서버에 직접 물어 그 글을 띄운다(웹뷰가 넘긴 글이 아니다). 토큰·서명은 싣지 않는다 */
export function confirmView(ws, nonce) {
  const e = pending.get(String(nonce ?? ''));
  if (!e || e.ws !== ws || e.exp <= nowFn()) throw cerr('not_found', 404);
  return { op: e.op, account: e.account, digest: e.digest, exp: e.exp, title: e.title, body: e.text };
}

/**
 * 확인 쓰기 — 맞으면 그 nonce를 없애고(1회) 통과, 아니면 GoogleError:
 *  confirm_required(확인 없음) · confirm_invalid(서명·토큰 틀림, 모르는 nonce) · confirm_used(이미 씀) · confirm_expired(2분 지남) · confirm_mismatch(op·계정·내용이 다름).
 * 틀린 시도도 그 nonce를 태운다(사람이 확인한 nonce로 다른 내용을 맞혀 보는 길을 막는다).
 */
export function consumeConfirm(ws, op, account, body = {}) {
  const c = body?.confirmation;
  if (!c || typeof c !== 'object' || typeof c.nonce !== 'string' || !c.nonce) throw cerr('confirm_required', 403);
  const now = nowFn();
  const e = pending.get(c.nonce);
  if (!e) { sweep(now); throw used.has(c.nonce) ? cerr('confirm_used', 409) : cerr('confirm_invalid', 403); }
  pending.delete(c.nonce);
  used.set(c.nonce, e.exp);
  if (e.exp <= now) throw cerr('confirm_expired', 409);
  const msg = confirmMessage(c.nonce, e.op, e.account, e.digest, e.exp);
  const key = nativeKey();
  let ok = false;
  if (key) {
    try { ok = typeof c.sig === 'string' && /^[0-9a-f]{128}$/i.test(c.sig) && edVerify(null, Buffer.from(msg), key, Buffer.from(c.sig, 'hex')); } catch { ok = false; }
  } else if (typeof c.token === 'string' && /^[0-9a-f]{64}$/i.test(c.token)) {
    ok = timingSafeEqual(Buffer.from(c.token.toLowerCase(), 'hex'), Buffer.from(hmac(msg), 'hex'));
  }
  if (!ok) throw cerr('confirm_invalid', 403);
  if (e.ws !== ws || e.op !== op || e.account !== s(account) || e.digest !== confirmDigest(op, account, body)) throw cerr('confirm_mismatch', 409);
}
