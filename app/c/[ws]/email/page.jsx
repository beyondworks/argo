'use client';
// 메일 — 계정·메일함 | 목록 | 읽기(에이미 OfficeMail·Lean Office Mail.jsx와 같은 3단). 여러 Google 계정을 함께 보고, 계정마다 또는 모든 계정을 고른다.
// 유건 2026-12-09 「좌측 레일에 '메일' 만들어서 Aimee & Lean-Office에 적용된 다중 메일 연결 및 메일 인터페이스까지 똑같이 구현해줘.」
// 데이터는 api.mjs(계약서는 그 파일 머리). 서버가 아직 없으면(404) 계정 연결 안내, ?sample=1이면 샘플 메일(위에 「샘플」).
// 규칙(순수 함수)은 model.mjs, 글은 dict.mjs. 기존 /mail(쪽지함)과는 다른 화면이다.
import { Suspense, memo, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon, Spinner, ConfirmModal, isTauriApp } from '../../../ui';
import { useLang } from '../../../i18n';
import { openAuthUrl } from '../settings/connector-open.mjs';
import { tr } from './dict.mjs';
import { serverClient, sampleClient, fileToPart } from './api.mjs';
import { confirmationOf, nativeSign, confirmErrorText } from './confirm.mjs'; // 보내기·영구 삭제 1회용 확인(#1238)

// @tauri-apps/api/core를 불러오면 0.1.89~0.1.94 재시작 조각(6638)의 해시가 바뀌어 옛 버전 업데이트가 실패한다(use-app-update.js와 같은 이유) — 내부 invoke를 쓴다.
const tauriInvoke = (...a) => (window.__TAURI_INTERNALS__?.invoke ? window.__TAURI_INTERNALS__.invoke(...a) : Promise.reject(new Error('tauri unavailable')));
import {
  VIEWS, SYNC_MS, PAGE_ROWS, inView, byDate, folderCounts, localSearch, threadOf, mergeList, parseAddrs, replySubject, forwardSubject, replyTo, replyAll,
  fmtExact, fmtShort, linkify, quoteBlock, forwardBlock, composeBody, splitAttachments, isBlank, avatarOf, domainOf, fmtBytes, bulkTargets, restoredFolder,
  pickKeys, pickState, mailDoc, hasRemoteImages, MAIL_SANDBOX,
} from './model.mjs';
import './email.css';

/* 아이콘 — ui Icon에 없는 것만 여기서(lucide 선) */
const P = {
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  star: 'M11.5 2.3a.6.6 0 0 1 1 0l2.6 5.3 5.8.9a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.8.6L12 17.2l-5.2 2.8a.6.6 0 0 1-.8-.6l1-5.8-4.2-4.1a.6.6 0 0 1 .3-1l5.8-.9z',
  reply: 'm9 17-5-5 5-5M4 12h11a5 5 0 0 1 5 5v1',
  replyAll: 'm7 17-5-5 5-5M12 17l-5-5 5-5M7 12h9a5 5 0 0 1 5 5v1',
  forward: 'm15 17 5-5-5-5M20 12H9a5 5 0 0 0-5 5v1',
  x: 'M18 6 6 18M6 6l12 12',
  pencil: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  mailOpen: 'M21.2 8.4 13 3.3a2 2 0 0 0-2 0L2.8 8.4A2 2 0 0 0 2 10v8a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8a2 2 0 0 0-.8-1.6M22 10l-8.97 5.7a2 2 0 0 1-2.06 0L2 10',
  imageOff: 'M2 2l20 20M10.4 10.4a2 2 0 1 1-2.8-2.8M21 15V5a2 2 0 0 0-2-2H9M3 3v16a2 2 0 0 0 2 2h14M21 15l-3.1-3.1a2 2 0 0 0-2.8 0L14 13',
  paperclip: 'm21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
  draft: 'M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5zM14 2v6h6M10.4 12.6a2 2 0 0 1 3 3L8 21l-4 1 1-4z',
};
function Ico({ n, size = 16, fill = false }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;
}
const VIEW_ICON = { inbox: <Ico n="inbox" />, unread: <Icon name="mail" size={16} />, starred: <Ico n="star" />, drafts: <Ico n="draft" />, sent: <Icon name="send" size={16} />, archive: <Icon name="archive" size={16} />, trash: <Icon name="trash" size={16} /> };
const okAccount = (a) => a.status === 'ok';
const isDraft = (m) => m?.folder === 'drafts';
const inTrash = (m) => m?.folder === 'trash';
const VIEW_KEY = 'argo-email-view', LISTW_KEY = 'argo-email-list-w';
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 이번 화면만 */ } } };
const typing = (el) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);

function Avatar({ name, addr, size = 28 }) {
  const a = avatarOf(name, addr);
  return <span className={`em-av tone-${a.tone}`} style={{ width: size, height: size }} aria-hidden="true">{a.letter}</span>;
}

/** 글자 본문 — 주소(https://…)만 새 창 링크로. HTML을 끼워 넣지 않고 조각마다 그린다 */
function LinkedText({ text }) {
  const parts = useMemo(() => linkify(text), [text]);
  return <div className="em-text">{parts.map((p, i) => (p.t === 'url' ? <a key={i} href={p.v} target="_blank" rel="noopener noreferrer">{p.v}</a> : p.v))}</div>;
}

const MailRow = memo(function MailRow({ m, active, on, tag, onOpen, onPick, onStar, L, lang }) {
  const draft = isDraft(m);
  const who = draft ? (m.to ? L('email.toLine', { to: m.to }) : L('email.toNone')) : m.from || m.addr;
  return (
    <div className={`em-row${active ? ' on' : ''}${m.unread ? ' unread' : ''}${on ? ' picked' : ''}`} role="option" aria-selected={active} onClick={(e) => onOpen(m, e)}>
      <span className="em-av-slot" onClick={(e) => e.stopPropagation()}>
        <Avatar name={draft ? m.to : m.from} addr={draft ? parseAddrs(m.to)[0] : m.addr} />
        <input type="checkbox" className="em-box" checked={on} aria-label={L('email.pickOne', { subject: m.subject || L('email.noSubject') })} onChange={(e) => onPick(m.id, e.nativeEvent.shiftKey)} />
      </span>
      <span className="em-row-main">
        <span className="em-row-top">
          {m.unread && <span className="em-unread-dot" aria-hidden="true" />}
          <span className="em-from">{who}</span>
          {draft && <span className="em-badge">{L('email.draftBadge')}</span>}
          <span className="em-time" title={fmtExact(m.at, lang)}>{fmtShort(m.at, lang)}</span>
        </span>
        <span className="em-subject">{m.subject?.trim() || L('email.noSubject')}{m.hasAttach && <span className="em-clip"><Ico n="paperclip" size={12} /></span>}</span>
        <span className="em-snippet">{tag && <span className="em-tag">{tag}</span>}{m.snippet}</span>
      </span>
      {!draft && !inTrash(m) && (
        <button type="button" className={`em-star${m.starred ? ' on' : ''}`} aria-pressed={!!m.starred} aria-label={L(m.starred ? 'email.unstar' : 'email.star')} title={L(m.starred ? 'email.unstar' : 'email.star')}
          onClick={(e) => { e.stopPropagation(); onStar(m); }}><Ico n="star" size={14} fill={!!m.starred} /></button>
      )}
    </div>
  );
});

/* ── 읽기 ── */
function Body({ client, m, L, lang }) {
  const [c, setC] = useState(null), [err, setErr] = useState(null), [n, setN] = useState(0), [images, setImages] = useState(false);
  useEffect(() => {
    let live = true; setC(null); setErr(null); setImages(false);
    client.read(m).then((x) => live && setC(x), (e) => live && setErr({ code: e?.code, status: e?.status }));
    return () => { live = false; };
  }, [client, m.id, n]);
  const download = async (a) => {
    try {
      const blob = await client.attachment(m, a);
      const url = URL.createObjectURL(blob);
      Object.assign(document.createElement('a'), { href: url, download: a.name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { /* 첨부를 못 받으면 칩이 그대로 — 다시 누르면 된다 */ }
  };
  if (err) return (
    <div className="em-fail" role="alert">
      <p>{L(err.code === 'expired' ? 'email.readExpired' : err.status === 404 ? 'email.readGone' : 'email.readFailed')}</p>
      {err.code !== 'expired' && err.status !== 404 && <button type="button" className="btn sm pill" onClick={() => setN((x) => x + 1)}><Icon name="refresh" size={13} /> {L('email.retry')}</button>}
    </div>
  );
  if (!c) return <div className="em-skel-lines" aria-busy="true"><span /><span /><span /></div>;
  const held = c.html && !images && hasRemoteImages(c.html);
  return (
    <div className="em-body">
      {c.attachments?.length > 0 && <div className="em-atts">{c.attachments.map((a) => (
        <button key={a.id} type="button" className="em-att" onClick={() => download(a)}><Icon name="doc" size={13} /><span>{a.name}</span><small>{fmtBytes(a.size)}</small></button>
      ))}</div>}
      {held && <p className="em-held"><Ico n="imageOff" size={14} /><span>{L('email.imagesHeld')}</span><button type="button" className="btn sm pill ghost" onClick={() => setImages(true)}>{L('email.showImages')}</button></p>}
      {c.html
        ? <iframe className="em-frame" title={m.subject || L('email.noSubject')} sandbox={MAIL_SANDBOX} srcDoc={mailDoc(c.html, { images })} />
        : <LinkedText text={c.text ?? m.snippet ?? ''} />}
    </div>
  );
}

function Reader({ client, m, mails, accounts, L, lang, act, onBack }) {
  const [openIds, setOpenIds] = useState(() => new Set());
  useEffect(() => { setOpenIds(new Set()); }, [m?.id]);
  if (!m) return <div className="em-reader-empty"><Ico n="mailOpen" size={22} /><p>{L('email.select')}</p></div>;
  const thread = threadOf(mails, m);
  const earlier = thread.filter((x) => x.id !== m.id);
  const draft = isDraft(m), acct = accounts.find((a) => a.id === m.account);
  return (
    <article className="em-read">
      <div className="em-read-bar">
        <button type="button" className="icon-pill em-only-narrow" aria-label={L('email.back')} onClick={onBack}><Icon name="back" size={16} /></button>
        {inTrash(m) ? <>
          <button type="button" className="btn sm pill btn-primary" onClick={() => act.restore([m])}><Icon name="refresh" size={13} /> {L('email.restore')}</button>
          <span className="em-dim">{L('email.trashNote')}</span>
        </> : draft ? <>
          <button type="button" className="btn sm pill btn-primary" onClick={() => act.compose({ mode: 'draft', of: m.id })}><Ico n="pencil" size={13} /> {L('email.edit')}</button>
          <button type="button" className="btn sm pill" disabled={!m.to} onClick={() => act.ask({ kind: 'sendDraft', m })}><Icon name="send" size={13} /> {L('email.send')}</button>
          <button type="button" className="btn sm pill ghost" onClick={() => act.ask({ kind: 'deleteDraft', m })}><Icon name="trash" size={13} /> {L('email.deleteDraft')}</button>
        </> : <>
          <button type="button" className="btn sm pill" onClick={() => act.compose({ mode: 'reply', of: m.id })}><Ico n="reply" size={14} /><span className="em-bar-label">{L('email.reply')}</span></button>
          <button type="button" className="btn sm pill" onClick={() => act.compose({ mode: 'replyAll', of: m.id })}><Ico n="replyAll" size={14} /><span className="em-bar-label">{L('email.replyAll')}</span></button>
          <button type="button" className="btn sm pill" onClick={() => act.compose({ mode: 'forward', of: m.id })}><Ico n="forward" size={14} /><span className="em-bar-label">{L('email.forward')}</span></button>
          <span className="em-spacer" />
          <button type="button" className={`icon-pill em-star-btn${m.starred ? ' on' : ''}`} aria-pressed={!!m.starred} aria-label={L(m.starred ? 'email.unstar' : 'email.star')} title={L(m.starred ? 'email.unstar' : 'email.star')} onClick={() => act.star([m], !m.starred)}><Ico n="star" size={15} fill={!!m.starred} /></button>
          <button type="button" className="icon-pill" aria-label={L('email.markUnread')} title={L('email.markUnread')} onClick={() => act.read([m], true)}><Icon name="mail" size={15} /></button>
          {m.folder !== 'archive' && <button type="button" className="icon-pill" aria-label={L('email.archiveIt')} title={`${L('email.archiveIt')} (e)`} onClick={() => act.archive([m])}><Icon name="archive" size={15} /></button>}
          <button type="button" className="icon-pill" aria-label={L('email.trashIt')} title={`${L('email.trashIt')} (#)`} onClick={() => act.trash([m])}><Icon name="trash" size={15} /></button>
        </>}
      </div>
      <div className="em-read-body">
        <h2 className="em-thread-subject">{m.subject?.trim() || L('email.noSubject')}{thread.length > 1 && <span className="em-thread-n">{L('email.thread', { n: thread.length })}</span>}</h2>
        {earlier.map((x) => (openIds.has(x.id)
          ? <section key={x.id} className="em-msg"><MsgHead x={x} L={L} lang={lang} onToggle={() => setOpenIds((s) => { const nx = new Set(s); nx.delete(x.id); return nx; })} /><Body client={client} m={x} L={L} lang={lang} /></section>
          : <button key={x.id} type="button" className="em-msg em-msg-fold" onClick={() => setOpenIds((s) => new Set(s).add(x.id))}>
            <Avatar name={x.from} addr={x.addr} size={24} /><b>{x.from || x.addr}</b><span className="em-msg-snip">{x.snippet}</span><span className="em-time">{fmtShort(x.at, lang)}</span>
          </button>))}
        <section className="em-msg">
          <MsgHead x={m} L={L} lang={lang} acct={acct} />
          <Body client={client} m={m} L={L} lang={lang} />
        </section>
      </div>
    </article>
  );
}
function MsgHead({ x, L, lang, onToggle, acct }) {
  const draft = isDraft(x);
  return (
    <header className={`em-msg-head${onToggle ? ' clickable' : ''}`} onClick={onToggle}>
      <Avatar name={draft ? x.to : x.from} addr={draft ? parseAddrs(x.to)[0] : x.addr} size={32} />
      <div className="em-msg-who">
        <div className="em-msg-line">{draft ? <b>{L('email.draftBadge')}</b> : <><b>{x.from || x.addr}</b>{x.from && x.from !== x.addr && <span className="em-dim">&lt;{x.addr}&gt;</span>}</>}</div>
        <dl className="em-heads">
          {(x.to || draft) && <><dt>{L('email.to')}</dt><dd>{x.to || L('email.toNone')}</dd></>}
          {acct && <><dt>{L('email.accounts')}</dt><dd>{acct.address}</dd></>}
        </dl>
      </div>
      <time className="em-date" dateTime={x.at}>{fmtExact(x.at, lang)}</time>
    </header>
  );
}

/* ── 작성 창 — 받는 사람·참조·제목·본문·원문(답장·전달)·첨부, 보내기 전 확인, 멈추면 임시 보관함에 자동 저장 ── */
const TITLE = { new: 'email.compose', reply: 'email.reply', replyAll: 'email.replyAll', forward: 'email.forward', draft: 'email.edit' };
function Compose({ ws, spec, client, mails, accounts, L, lang, onClose, notify, reload }) {
  const usable = accounts.filter(okAccount);
  const src = spec.of ? mails.find((x) => x.id === spec.of) : null;
  const kind = spec.mode ?? 'new';
  const me = (acc) => usable.find((a) => a.id === acc)?.address ?? '';
  const [f, setF] = useState(() => ({
    from: src?.account ?? usable[0]?.id ?? '',
    to: kind === 'reply' && src ? replyTo(src, me(src.account)) : kind === 'draft' ? src?.to ?? '' : '',
    cc: '', subject: src ? (kind === 'forward' ? forwardSubject(src.subject) : kind === 'draft' ? src.subject ?? '' : replySubject(src.subject)) : '', text: '',
  }));
  const [showCc, setShowCc] = useState(false);
  const [ref, setRef] = useState({ threadId: kind === 'forward' ? null : src?.threadId ?? null, inReplyTo: null, references: null, draftId: kind === 'draft' ? src?.draftId ?? null : null, quote: null });
  const [quoteOn, setQuoteOn] = useState(true);
  const [ready, setReady] = useState(!src);
  const [files, setFiles] = useState([]);
  const [save, setSave] = useState({ state: 'idle', at: null });
  const [step, setStep] = useState('edit'); // edit | confirm | discard | sending
  const [fail, setFail] = useState('');
  const [conf, setConf] = useState(null); // { c: 서버 확인 응답, msg: 확인받은 그 본문 } — 보낼 때 같은 객체를 쓴다(내용이 바뀌면 confirm_mismatch)
  const latest = useRef(null); latest.current = { f, ref, quoteOn, files };
  const dirty = useRef(false), timer = useRef(null), saving = useRef(null), input = useRef(null);

  useEffect(() => {
    if (!src) return undefined;
    let live = true;
    client.read(src).then((c) => {
      if (!live) return;
      if (kind === 'draft') { setF((x) => ({ ...x, cc: c.cc ?? '', text: c.text ?? '' })); if (c.cc) setShowCc(true); setRef((r) => ({ ...r, inReplyTo: c.inReplyTo || null, references: c.references || null })); }
      else {
        if (kind === 'replyAll') { const r = replyAll(src, c.cc, me(src.account)); setF((x) => ({ ...x, to: r.to, cc: r.cc })); if (r.cc) setShowCc(true); }
        setRef((r) => ({ ...r, inReplyTo: kind === 'forward' ? null : c.messageId || null, references: kind === 'forward' ? null : c.references || null, quote: kind === 'forward' ? forwardBlock(src, c, lang) : quoteBlock(src, c, lang) }));
      }
      setReady(true);
    }, () => { if (live) { setReady(true); notify(L('email.readFailed')); } });
    return () => { live = false; };
  }, []);

  const split = splitAttachments(files);
  const toList = parseAddrs(f.to), ccList = parseAddrs(f.cc);
  const hasBody = !!f.text.trim() || (kind === 'forward' && quoteOn && !!ref.quote);
  const toBad = !!f.to.trim() && !toList.length;
  const blocked = !f.from ? 'email.noAccount' : !toList.length ? (toBad ? 'email.badTo' : 'email.needTo') : !hasBody ? 'email.needBody' : null;
  const message = async (attach = split.attach) => {
    const { f: v, ref: r, quoteOn: q } = latest.current;
    const body = composeBody({ text: v.text, quote: q ? r.quote : null });
    return { account: v.from, from: me(v.from), to: v.to, cc: v.cc, subject: v.subject, text: body.text, html: body.html,
      threadId: r.threadId ?? undefined, inReplyTo: r.inReplyTo ?? undefined, references: r.references ?? undefined, draftId: r.draftId ?? undefined,
      attachments: await Promise.all(attach.map(fileToPart)) };
  };
  const flushSave = async () => {
    clearTimeout(timer.current);
    while (saving.current) await saving.current;
    if (!dirty.current) return true;
    const { f: v, ref: r } = latest.current;
    if (isBlank({ ...v, files: latest.current.files.length }) && !r.draftId) { dirty.current = false; return true; }
    if (!v.from) return false;
    dirty.current = false; setSave({ state: 'saving', at: null });
    const run = (async () => {
      try { const out = await client.draft(await message()); setRef((x) => ({ ...x, draftId: out.draftId ?? x.draftId })); latest.current.ref = { ...latest.current.ref, draftId: out.draftId ?? latest.current.ref.draftId }; setSave({ state: 'saved', at: Date.now() }); return true; }
      catch { dirty.current = true; setSave({ state: 'error', at: null }); return false; }
    })();
    saving.current = run; const ok = await run; saving.current = null; return ok;
  };
  const touch = () => { dirty.current = true; clearTimeout(timer.current); timer.current = setTimeout(() => { flushSave(); }, latest.current.files.length ? 5000 : 1500); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const edit = (k) => (e) => { const v = e.target.value; setF((x) => ({ ...x, [k]: v })); touch(); };
  const close = async () => {
    if (step === 'sending') return;
    const had = !!latest.current.ref.draftId || dirty.current;
    onClose();
    const ok = await flushSave();
    if (had && ok && latest.current.ref.draftId) { notify(L('email.closedSaved')); reload('drafts'); }
    else if (!ok) notify(L('email.saveFailed'));
  };
  const discard = async () => {
    clearTimeout(timer.current); while (saving.current) await saving.current;
    onClose();
    const id = latest.current.ref.draftId;
    if (id) await client.draftDelete({ id: mails.find((x) => x.draftId === id)?.id ?? `draft:${id}`, account: latest.current.f.from, draftId: id }).catch(() => {});
    notify(L('email.discarded')); reload('drafts');
  };
  // [보내기] → 서버 확인(#1238). 앱이면 OS 확인 창에서 바로 보내고, 브라우저면 서버 확인 글을 보인 뒤 [보내기]를 한 번 더 누른다
  const done = () => { onClose(); notify(L('email.sentOk')); reload('sent'); };
  const prepare = async () => {
    setStep('sending'); setFail(''); clearTimeout(timer.current);
    while (saving.current) await saving.current;
    try {
      const msg = await message();
      const c = await client.askConfirm('send', msg.account, msg);
      if (c.mode === 'native') {
        const sig = await nativeSign(ws, c.nonce, tauriInvoke, isTauriApp());
        if (!sig) { setStep('edit'); return; } // 사람이 OS 창에서 취소
        await client.send(msg, confirmationOf(c, sig)); done(); return;
      }
      setConf({ c, msg }); setStep('confirm');
    } catch (e) { setStep('edit'); setFail(confirmErrorText(e, L, 'email.sendFailed')); }
  };
  const send = async () => {
    if (!conf) return;
    setStep('sending'); setFail('');
    try { await client.send(conf.msg, confirmationOf(conf.c)); done(); }
    catch (e) { setConf(null); setStep('edit'); setFail(confirmErrorText(e, L, 'email.sendFailed')); }
  };
  const serverText = conf?.c?.mode === 'server' ? conf.c : null;
  const status = save.state === 'saving' ? L('email.saving') : save.state === 'saved' ? L('email.savedAt', { time: new Date(save.at).toLocaleTimeString(lang === 'en' ? 'en-US' : 'ko-KR', { hour: 'numeric', minute: '2-digit' }) }) : save.state === 'error' ? L('email.saveFailed') : '';
  return (
    <div className="em-overlay" onClick={close} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <div className="card card-float em-compose" role="dialog" aria-modal="true" aria-label={L(TITLE[kind])} onClick={(e) => e.stopPropagation()}>
        <div className="em-compose-head">
          <b>{step === 'confirm' && serverText?.title ? serverText.title : L(step === 'confirm' || step === 'sending' ? 'email.confirmTitle' : step === 'discard' ? 'email.discardTitle' : TITLE[kind])}</b>
          <button type="button" className="icon-pill" aria-label={L('email.close')} onClick={close}><Ico n="x" size={15} /></button>
        </div>
        {(step === 'confirm' || (step === 'sending' && conf)) && serverText ? (
          <div className="em-compose-body em-confirm"><pre className="em-confirm-text">{serverText.body}</pre></div>
        ) : step === 'confirm' || step === 'sending' ? (
          <div className="em-compose-body em-confirm">
            <p><b>{f.subject.trim() || L('email.noSubject')}</b></p>
            <dl className="em-heads"><dt>{L('email.to')}</dt><dd>{toList.join(', ')}</dd>{ccList.length > 0 && <><dt>{L('email.cc')}</dt><dd>{ccList.join(', ')}</dd></>}</dl>
            <p className="em-dim">{[L('email.sumTo', { n: toList.length }), ccList.length && L('email.sumCc', { n: ccList.length }), split.attach.length ? L('email.sumAtt', { n: split.attach.length }) : L('email.sumNoAtt')].filter(Boolean).join(' · ')}</p>
          </div>
        ) : step === 'discard' ? <div className="em-compose-body"><p>{L('email.discardBody')}</p></div> : (
          <div className="em-compose-body" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); if (!blocked && !split.over.length) prepare(); } }}>
            {usable.length > 1 && <label className="em-field"><span>{L('email.fromAccount')}</span><select value={f.from} onChange={edit('from')}>{usable.map((a) => <option key={a.id} value={a.id}>{a.address}</option>)}</select></label>}
            <label className="em-field"><span>{L('email.to')}</span><span className="em-to-row"><input value={f.to} onChange={edit('to')} aria-invalid={toBad || undefined} autoFocus={kind === 'new' || kind === 'forward'} />
              {!showCc && <button type="button" className="em-link-btn" onClick={() => setShowCc(true)}>{L('email.addCc')}</button>}</span></label>
            {showCc && <label className="em-field"><span>{L('email.cc')}</span><input value={f.cc} onChange={edit('cc')} /></label>}
            <label className="em-field"><span>{L('email.subject')}</span><input value={f.subject} onChange={edit('subject')} /></label>
            <textarea className="em-editor" value={f.text} placeholder={L('email.placeholder')} onChange={edit('text')} autoFocus={kind === 'reply' || kind === 'replyAll'} disabled={!ready} />
            {(ref.quote || (src && !ready && kind !== 'draft')) && <div className="em-quote">
              <div className="em-quote-head"><span>{L('email.quote')}</span>{ref.quote && <button type="button" className="em-link-btn" onClick={() => { setQuoteOn((v) => !v); touch(); }}>{L(quoteOn ? 'email.quoteHide' : 'email.quoteShow')}</button>}</div>
              {!ref.quote ? <p className="em-dim">{L('email.quoteLoading')}</p> : quoteOn && <pre className="em-quote-body">{ref.quote.text}</pre>}
            </div>}
            <div className="em-attach-row">
              <button type="button" className="btn sm pill" onClick={() => input.current?.click()}><Ico n="paperclip" size={13} /> {L('email.attach')}</button>
              <span className="em-dim">{L('email.attachHint')}</span>
              <input ref={input} type="file" multiple hidden onChange={(e) => { const l = [...e.target.files]; e.target.value = ''; setFiles((x) => [...x, ...l]); touch(); }} />
            </div>
            {files.length > 0 && <div className="em-files">{files.map((x, i) => (
              <span key={i} className={`em-att${split.over.includes(x) ? ' over' : ''}`}><Icon name="doc" size={12} /><span>{x.name}</span><small>{fmtBytes(x.size)}</small>
                <button type="button" className="em-chip-x" aria-label={L('email.remove', { name: x.name })} onClick={() => { setFiles((cur) => cur.filter((_, j) => j !== i)); touch(); }}><Ico n="x" size={11} /></button></span>
            ))}</div>}
            {split.over.length > 0 && <p className="em-warn" role="status">{L('email.overCap', { n: split.over.length })}</p>}
            {fail && <p className="em-warn" role="alert">{fail}</p>}
          </div>
        )}
        <div className="em-compose-foot">
          {step === 'confirm' || step === 'sending' ? <>
            <span className="em-spacer" />
            <button type="button" className="btn sm pill" disabled={step === 'sending'} onClick={() => { setConf(null); setStep('edit'); }}>{L('email.backEdit')}</button>
            <button type="button" className="btn sm pill btn-primary" disabled={step === 'sending'} onClick={send} autoFocus>{step === 'sending' ? <Spinner size={12} /> : <Icon name="send" size={13} />} {L(step === 'sending' ? 'email.sending' : 'email.send')}</button>
          </> : step === 'discard' ? <>
            <span className="em-spacer" />
            <button type="button" className="btn sm pill" onClick={() => setStep('edit')}>{L('email.backEdit')}</button>
            <button type="button" className="btn sm pill btn-danger" onClick={discard}>{L('email.discard')}</button>
          </> : <>
            <span className="em-dim em-save" role="status">{status}</span>
            {(ref.draftId || dirty.current) && <button type="button" className="btn sm pill ghost" onClick={() => setStep('discard')}><Icon name="trash" size={13} /> {L('email.discard')}</button>}
            <button type="button" className="btn sm pill btn-primary" disabled={!!blocked || split.over.length > 0} title={blocked ? L(blocked) : undefined} onClick={prepare}><Icon name="send" size={13} /> {L('email.send')}</button>
          </>}
        </div>
      </div>
    </div>
  );
}

/* ── 계정 ── */
function AccountList({ accounts, pick, setPick, L, onAdd, onBye, onReconnect }) {
  return (
    <div className="em-accounts">
      <div className="em-sec-h">{L('email.accounts')}</div>
      {accounts.length > 1 && <button type="button" className={`em-acct${pick === 'all' ? ' on' : ''}`} onClick={() => setPick('all')}><span className="em-acct-dot all" /><span className="em-acct-addr">{L('email.allAccounts')}</span></button>}
      {accounts.map((a) => (
        <div key={a.id} className={`em-acct${pick === a.id ? ' on' : ''}`} role="button" tabIndex={0} title={a.address}
          onClick={() => setPick(accounts.length > 1 ? a.id : 'all')} onKeyDown={(e) => { if (e.key === 'Enter') setPick(accounts.length > 1 ? a.id : 'all'); }}>
          <span className={`em-acct-dot${okAccount(a) ? '' : ' ask'}`} />
          <span className="em-acct-addr">{a.address}</span>
          {a.hosted_domain && <span className="em-badge">{L('email.work')}</span>}
          {!okAccount(a) && <button type="button" className="em-link-btn" onClick={(e) => { e.stopPropagation(); onReconnect(a); }}>{L(a.status === 'scope_needed' ? 'email.addScope' : 'email.reconnect')}</button>}
          <button type="button" className="icon-pill sm em-acct-x" aria-label={`${L('email.disconnect')} · ${a.address}`} title={L('email.disconnect')} onClick={(e) => { e.stopPropagation(); onBye(a); }}><Ico n="x" size={12} /></button>
        </div>
      ))}
      <button type="button" className="em-acct em-acct-add" onClick={onAdd}><Icon name="plus" size={14} /><span className="em-acct-addr">{L('email.addAccount')}</span></button>
    </div>
  );
}

function ConnectPanel({ L, supported, onConnect, busy, waiting }) {
  return (
    <div className="em-connect">
      <span className="em-connect-ico"><Icon name="mail" size={22} /></span>
      <h3>{L('email.connectTitle')}</h3>
      <p>{L('email.connectSub')}</p>
      {supported ? <button type="button" className="btn pill btn-primary" disabled={busy} onClick={onConnect}>{busy ? <Spinner size={12} /> : null} {L('email.connectGoogle')}</button>
        : <p className="em-dim">{L('email.connectNotReady')}</p>}
      {waiting && <p className="em-dim" role="status">{L('email.connectWaiting')}</p>}
      <a className="em-link-btn" href="?sample=1">{L('email.trySample')}</a>
    </div>
  );
}

function EmailInner({ ws }) {
  const { lang } = useLang();
  const L = useCallback((k, v) => tr(lang, k, v), [lang]);
  const sp = useSearchParams();
  const sample = sp.get('sample') === '1';
  const client = useMemo(() => (sample ? sampleClient(lang) : serverClient(ws)), [ws, sample]);
  const [accounts, setAccounts] = useState(null);     // null = 읽는 중
  const [supported, setSupported] = useState(true);   // 서버에 메일 기능이 있나(404면 false)
  const [mails, setMails] = useState([]);
  const [view, setViewState] = useState('inbox');
  const [pick, setPick] = useState('all');
  const [openId, setOpenId] = useState(null);
  const [loading, setLoading] = useState(false), [failN, setFailN] = useState(0), [again, setAgain] = useState(0);
  const [search, setSearch] = useState(null), [q, setQ] = useState('');
  const [sel, setSel] = useState(() => new Set()); const anchor = useRef(null);
  const [toast, setToast] = useState(null);
  const [compose, setCompose] = useState(null);
  const [ask, setAsk] = useState(null);
  const [gate, setGate] = useState(null); // 1회용 확인 창(#1238) { title, body, pre, tone, label, resolve } — 키보드 효과가 읽으므로 위에 둔다
  const [connect, setConnect] = useState({ busy: false, waiting: false });
  const [checked, setChecked] = useState(0);
  const [listW, setListW] = useState(360);
  const [shown, setShown] = useState(PAGE_ROWS);
  const searchRef = useRef(null), listRef = useRef(null), asked = useRef(0), hist = useRef({});

  useEffect(() => { const v = store.get(VIEW_KEY, 'inbox'); if (VIEWS.includes(v)) setViewState(v); const w = Number(store.get(LISTW_KEY, 0)); if (w >= 280 && w <= 560) setListW(w); }, []);
  const setView = (v) => { setViewState(v); store.set(VIEW_KEY, v); };
  const notify = useCallback((text, undo) => { setToast({ text, undo, k: Date.now() }); }, []);
  useEffect(() => { if (!toast) return undefined; const id = setTimeout(() => setToast(null), toast.undo ? 6000 : 3500); return () => clearTimeout(id); }, [toast]);

  // 계정 — 서버가 메일 기능을 모르면(404) 연결 안내만
  const loadAccounts = useCallback(() => client.accounts().then((a) => { setAccounts(a); setSupported(true); return a; }, (e) => { setAccounts([]); setSupported(!(e?.status === 404)); return []; }), [client]);
  useEffect(() => { setAccounts(null); setMails([]); setOpenId(null); loadAccounts(); }, [loadAccounts]);
  const okIds = (accounts ?? []).filter(okAccount).map((a) => a.id).join(',');

  // 목록 받기 — 계정마다 받아 합친다. 실패한 계정 수는 띠로 알린다(만료는 다시 연결 띠가 따로)
  const pull = useCallback(async (v, { q: query = null } = {}) => {
    const targets = (accounts ?? []).filter(okAccount);
    if (!targets.length) return { ids: [], failed: 0 };
    const rs = await Promise.allSettled(targets.map((a) => client.list({ account: a.id, folder: v ?? 'inbox', ...(query ? { q: query } : {}) })));
    const got = [], done = new Set(), order = []; let failed = 0;
    rs.forEach((r, i) => { if (r.status === 'fulfilled') { done.add(targets[i].id); got.push(...r.value.items); order.push(...(r.value.ids ?? []).map((g) => `${targets[i].id}.${g}`)); } else { failed += 1; if (r.reason?.code === 'expired') setAccounts((as) => as.map((a) => (a.id === targets[i].id ? { ...a, status: 'expired' } : a))); } });
    setMails((cur) => mergeList(cur, got, { view: query ? null : v, done, append: !!query }));
    setChecked(Date.now());
    return { ids: [...new Set([...order, ...got.sort(byDate).map((m) => m.id)])], failed };
  }, [client, okIds]);
  useEffect(() => {
    if (!okIds) return undefined;
    let live = true; setLoading(true);
    pull(view).then((r) => live && setFailN(r.failed), () => live && setFailN(okIds.split(',').length)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [view, okIds, again, pull]);
  // 자동 갱신 — 화면이 보이는 동안 30초마다 바뀐 것만(sync), 숨긴 탭은 멈춘다
  useEffect(() => {
    if (!okIds) return undefined;
    let id = null;
    const tick = async () => {
      try {
        const res = await client.sync({ accounts: okIds.split(',').map((a) => ({ account: a, since: hist.current[a] ?? null })) });
        for (const r of res.results ?? []) {
          if (r.error) continue;
          if (r.historyId) hist.current[r.account] = r.historyId;
          if (r.reset) { pull(view); continue; }
          const gone = new Set((r.gone ?? []).map((g) => `${r.account}.${g}`));
          if ((r.changed ?? []).length || gone.size) setMails((cur) => mergeList(cur.filter((m) => !gone.has(m.id)), r.changed ?? [], { append: true }));
        }
        setChecked(Date.now());
      } catch { /* 다음 차례에 다시 */ }
    };
    const start = () => { if (!id && !document.hidden) id = setInterval(tick, SYNC_MS); };
    const stop = () => { clearInterval(id); id = null; };
    const vis = () => (document.hidden ? stop() : start());
    start(); document.addEventListener('visibilitychange', vis);
    return () => { stop(); document.removeEventListener('visibilitychange', vis); };
  }, [client, okIds, view, pull]);

  // 목록
  const rows = useMemo(() => {
    if (search) { const by = new Map(mails.map((m) => [m.id, m])); return search.ids.map((x) => by.get(x)).filter((m) => m && m.folder !== 'trash' && (pick === 'all' || m.account === pick)).sort(byDate); }
    return mails.filter((m) => inView(m, view, pick)).sort(byDate);
  }, [mails, view, pick, search]);
  const keys = useMemo(() => rows.map((m) => m.id), [rows]);
  const cur = mails.find((m) => m.id === openId && (m.folder !== 'trash' || view === 'trash')) ?? null;
  const counts = useMemo(() => folderCounts(mails, pick), [mails, pick]);
  const multi = (accounts ?? []).length > 1;
  const tags = useMemo(() => new Map((accounts ?? []).map((a) => [a.id, domainOf(a.address)])), [accounts]);
  useEffect(() => { setSel(new Set()); anchor.current = null; setShown(PAGE_ROWS); listRef.current?.scrollTo?.(0, 0); }, [view, pick, search?.q]);
  const drawn = rows.length > shown ? rows.slice(0, Math.max(shown, rows.findIndex((m) => m.id === openId) + 20)) : rows;

  /* 동작 — 화면을 먼저 바꾸고 서버에 보낸다. 실패하면 되돌리고 알린다 */
  const patch = (list, fn) => setMails((cur0) => cur0.map((m) => (list.some((x) => x.id === m.id) ? { ...m, ...fn(m) } : m)));
  const guard = (p, undo) => p.catch(() => { undo?.(); notify(L('email.failed')); });
  const leaveIf = (list) => { if (list.some((m) => m.id === openId)) setOpenId(null); };
  const act = {
    compose: (spec) => setCompose({ ...spec, n: Date.now() }), // n = 창을 새로 열 때만 바뀌는 열쇠
    ask: (spec) => (spec.kind === 'sendDraft' ? sendDraft(spec.m) : setAsk(spec)), // 초안 보내기는 서버 확인(#1238)을 거친다
    read: (list, unread) => { patch(list, () => ({ unread })); list.forEach((m) => guard(client.flag(m, { unread }), () => patch([m], () => ({ unread: !unread })))); },
    star: (list, on) => { patch(list, () => ({ starred: on })); list.forEach((m) => guard(client.star(m, on), () => patch([m], () => ({ starred: !on })))); },
    archive: (list) => {
      const back = list.map((m) => [m, m.folder]);
      patch(list, () => ({ folder: 'archive' })); leaveIf(list);
      list.forEach((m) => guard(client.flag(m, { folder: 'archive' }), () => patch([m], () => ({ folder: m.folder }))));
      notify(list.length > 1 ? L('email.archivedN', { n: list.length }) : L('email.archived'), () => { back.forEach(([m, f]) => { patch([m], () => ({ folder: f })); guard(client.flag(m, { folder: f })); }); });
    },
    trash: (list) => {
      const mailsOnly = list.filter((m) => !inTrash(m));
      patch(mailsOnly, (m) => ({ folder: 'trash', trashedFrom: m.folder })); leaveIf(mailsOnly);
      mailsOnly.forEach((m) => guard(client.trash(m, true), () => patch([m], () => ({ folder: m.folder, trashedFrom: undefined }))));
      notify(mailsOnly.length > 1 ? L('email.trashedN', { n: mailsOnly.length }) : L('email.trashed'), () => { patch(mailsOnly, (m) => ({ folder: m.trashedFrom ?? 'inbox', trashedFrom: undefined })); mailsOnly.forEach((m) => guard(client.trash(m, false))); });
    },
    restore: (list) => {
      const inT = list.filter(inTrash);
      const to = new Map(inT.map((m) => [m.id, restoredFolder(m)]));
      patch(inT, (m) => ({ folder: to.get(m.id), trashedFrom: undefined })); leaveIf(inT);
      inT.forEach((m) => guard(client.trash(m, false), () => patch([m], () => ({ folder: 'trash' }))));
      notify(inT.length > 1 ? L('email.restoredN', { n: inT.length }) : L('email.restored', { box: L(`email.${to.get(inT[0]?.id) ?? 'inbox'}`) }), () => { patch(inT, (m) => ({ folder: 'trash', trashedFrom: to.get(m.id) })); inT.forEach((m) => guard(client.trash(m, true))); });
    },
  };
  const open = useCallback((m, e) => {
    // 고르는 중 터치(또는 ⌘·Ctrl)는 열지 않고 넣고 뺀다(Gmail 앱 관례)
    if (sel.size && (e?.metaKey || e?.ctrlKey || e?.nativeEvent?.pointerType === 'touch')) { setSel((s) => pickKeys(s, m.id, { keys })); return; }
    setOpenId(m.id);
    if (m.unread) act.read([m], false);
  }, [sel, keys]);
  const onPick = useCallback((id, shift) => { setSel((s) => pickKeys(s, id, { keys, anchor: anchor.current, shift })); anchor.current = id; }, [keys]);
  const onStar = useCallback((m) => act.star([m], !m.starred), [mails]);

  // 검색 — 이 기기에 있는 것을 먼저, 서버(Gmail) 결과가 오면 합친다
  const runSearch = async (raw) => {
    const text = raw.trim();
    if (!text) { asked.current += 1; setSearch(null); return; }
    const mine = (asked.current += 1), here = localSearch(mails, text);
    setSearch({ q: text, ids: here, busy: true });
    try { const r = await pull(view, { q: text }); if (asked.current === mine) setSearch({ q: text, ids: [...new Set([...r.ids, ...here])], busy: false, some: r.failed > 0 }); }
    catch { if (asked.current === mine) setSearch({ q: text, ids: here, busy: false, some: true }); }
  };
  const clearSearch = () => { setQ(''); asked.current += 1; setSearch(null); };
  const pickView = (v) => { setView(v); clearSearch(); setOpenId(null); };

  // 키보드 — j/k 이동, e 보관, r 답장, s 별표, # 휴지통, / 검색(입력 중이 아닐 때)
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement) || compose || ask || gate) return;
      const i = rows.findIndex((m) => m.id === openId);
      if (e.key === 'j' || e.key === 'k') { const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'j' ? 1 : -1)))]; if (next) open(next); }
      if (!cur || isDraft(cur) || inTrash(cur)) { if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); } return; }
      if (e.key === 'e' && cur.folder !== 'archive') act.archive([cur]);
      if (e.key === 'r') act.compose({ mode: 'reply', of: cur.id });
      if (e.key === 's') act.star([cur], !cur.starred);
      if (e.key === '#') act.trash([cur]);
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rows, openId, cur, compose, ask, gate]);

  // 계정 연결 — 서버가 준 Google 동의 주소를 연다(앱은 시스템 브라우저). 끝나면 목록이 바뀔 때까지 3초마다 계정을 다시 읽는다(최대 3분)
  const startConnect = async (a, opt) => {
    if (sample) return;
    setConnect({ busy: true, waiting: false });
    try {
      const { url } = await client.start(a?.address, opt);
      if (url) await openAuthUrl(url, { tauri: isTauriApp(), openUrl: (u) => import('@tauri-apps/plugin-opener').then((x) => x.openUrl(u)), windowOpen: (...x) => window.open(...x) });
      setConnect({ busy: false, waiting: true });
    } catch { setConnect({ busy: false, waiting: false }); notify(L('email.connectFailed')); }
  };
  useEffect(() => {
    if (!connect.waiting) return undefined;
    const before = (accounts ?? []).length;
    const iv = setInterval(() => { loadAccounts().then((a) => { if (a.length !== before || a.every(okAccount)) setConnect({ busy: false, waiting: false }); }); }, 3000);
    const stop = setTimeout(() => setConnect({ busy: false, waiting: false }), 180_000);
    return () => { clearInterval(iv); clearTimeout(stop); };
  }, [connect.waiting]);

  // 1회용 확인(#1238) — 앱은 OS 확인 창, 브라우저는 서버가 준 글 그대로(pre-wrap), 샘플은 화면 문구. 취소면 null
  const guarded = async (op, account, body, fb) => {
    const c = await client.askConfirm(op, account, body);
    if (c.mode === 'native') { const sig = await nativeSign(ws, c.nonce, tauriInvoke, isTauriApp()); return sig ? { c, confirmation: confirmationOf(c, sig) } : null; }
    const ok = await new Promise((resolve) => setGate({ title: c.title || fb.title, body: c.body || fb.body, pre: !!c.body, tone: fb.tone, label: fb.label, resolve }));
    setGate(null);
    return ok ? { c, confirmation: confirmationOf(c) } : null;
  };
  const sendDraft = async (m) => {
    try {
      const g = await guarded('draftSend', m.account, { draftId: m.draftId }, { title: L('email.sendDraftTitle'), body: `${L('email.toLine', { to: m.to })} · ${m.subject || L('email.noSubject')}`, tone: 'primary', label: L('email.send') });
      if (!g) return;
      await client.draftSend(m, g.confirmation);
      setMails((c0) => c0.filter((x) => x.id !== m.id)); setOpenId(null); notify(L('email.sentOk')); pull('sent');
    } catch (e) { notify(confirmErrorText(e, L, 'email.failed')); }
  };
  // 영구 삭제 — 계정마다 확인을 따로 받는다(확인은 계정 하나에 묶인다). 휴지통 전체 비우기가 more면 확인부터 다시
  const runPurge = async (targets, picked) => {
    let n = 0, t = null;
    try {
      accounts: for (t of targets) {
        let more = true;
        while (more) {
          const body = t.ids ? { ids: t.ids } : {};
          const g = await guarded('purge', t.account, body, {
            title: picked ? L('email.purgeTitle', { n: t.total ?? 0 }) : L('email.purgeAllTitle'),
            body: L('email.purgeBody', { list: L('email.purgeCount', { addr: addr(t.account), n: t.total ?? '?' }) }), tone: 'danger', label: L('email.purge') });
          if (!g) break accounts; // 취소 = 남은 계정까지 멈춘다(계정 A에서 취소했는데 B 확인 창이 이어서 뜨지 않게)
          const r = await client.purge(t.account, t.ids, g.confirmation);
          n += r.deleted;
          const gone = new Set((r.ids ?? []).map((x) => `${t.account}.${x}`)); setMails((c0) => c0.filter((m) => !gone.has(m.id)));
          more = !t.ids && !!r.more;
        }
      }
      setSel(new Set()); if (n) notify(L('email.purged', { n }));
    } catch (e) {
      if (n) setSel(new Set()); // 앞 계정은 이미 지워졌다 — 선택을 풀고 지운 수도 같이 알린다
      const pre = n ? `${L('email.purged', { n })} · ` : '';
      // 영구 삭제는 메일 전권이 있어야 한다(#1236) — 권한이 모자라면 그 계정으로 전권 동의 창을 연다
      if (e?.code === 'scope_needed') { const acc = (accounts ?? []).find((x) => x.id === t?.account); notify(pre + L('email.purgeScope')); startConnect(acc, { full: true }); }
      else notify(pre + confirmErrorText(e, L, 'email.purgeFailed'));
    }
  };

  // 확인 창(연결 해제·임시 보관 메일 삭제)
  const [askBusy, setAskBusy] = useState(false);
  const runAsk = async () => {
    const a = ask; setAskBusy(true);
    try {
      if (a.kind === 'disconnect') { await client.disconnect(a.account.id); setMails((c0) => c0.filter((m) => m.account !== a.account.id)); setPick('all'); await loadAccounts(); notify(L('email.disconnected')); }
      if (a.kind === 'deleteDraft') { await client.draftDelete(a.m); setMails((c0) => c0.filter((m) => m.id !== a.m.id)); setOpenId(null); notify(L('email.draftDeleted')); }
      setAsk(null);
    } catch {
      setAsk(null);
      notify(L('email.failed'));
    }
    finally { setAskBusy(false); }
  };
  const askPurge = async (picked) => {
    const byAcc = new Map();
    if (picked) for (const m of picked.filter(inTrash)) { if (!byAcc.has(m.account)) byAcc.set(m.account, []); byAcc.get(m.account).push(m.gid); }
    else for (const a of (accounts ?? []).filter(okAccount).filter((a) => pick === 'all' || a.id === pick)) byAcc.set(a.id, null);
    const targets = await Promise.all([...byAcc].map(async ([account, ids]) => ({ account, ids, total: ids ? ids.length : await client.trashCount(account).catch(() => null) })));
    runPurge(targets.filter((x) => x.total == null || x.total > 0), !!picked);
  };

  // 목록 폭 끌기(280~560, 이 기기에 기억)
  const drag = (e) => {
    const x0 = e.clientX, w0 = listW;
    const mv = (ev) => setListW(Math.max(280, Math.min(560, w0 + ev.clientX - x0)));
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); setListW((w) => { store.set(LISTW_KEY, String(w)); return w; }); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };

  const all = pickState(sel, keys);
  const picked = rows.filter((m) => sel.has(m.id));
  const b = bulkTargets(picked, search ? 'search' : view);
  const done = (fn) => () => { fn(); setSel(new Set()); };
  const noAccounts = accounts !== null && !accounts.length;
  const expired = (accounts ?? []).filter((a) => a.status === 'expired');
  const needScope = (accounts ?? []).filter((a) => a.status === 'scope_needed'); // 캘린더만 동의한 계정 — 만료가 아니라 메일 권한 추가(#1236)
  const addr = (id) => (accounts ?? []).find((a) => a.id === id)?.address ?? '';

  return (
    <div className={`email-page${cur ? ' has-reader' : ''}`} style={{ '--em-list-w': `${listW}px` }}>
      {sample && <div className="em-sample-band" role="note"><span className="em-badge accent">{L('email.sample')}</span><span>{L('email.sampleNote')}</span></div>}
      <div className="em-grid">
        <aside className="em-folders" aria-label={L('email.folders')}>
          <button type="button" className="btn pill btn-primary em-compose-btn" disabled={!(accounts ?? []).some(okAccount)} onClick={() => act.compose({ mode: 'new' })}><Ico n="pencil" size={14} /> {L('email.compose')}</button>
          {accounts === null ? <div className="em-skel-lines"><span /><span /></div>
            : accounts.length > 0 && <AccountList accounts={accounts} pick={pick} setPick={setPick} L={L} onAdd={() => startConnect()} onReconnect={(a) => startConnect(a)} onBye={(a) => setAsk({ kind: 'disconnect', account: a })} />}
          <div className="em-sec-h">{L('email.folders')}</div>
          {VIEWS.map((v) => (
            <button key={v} type="button" className={`em-folder${view === v && !search ? ' on' : ''}`} aria-current={view === v && !search ? 'true' : undefined} onClick={() => pickView(v)}>
              {VIEW_ICON[v]}<span className="em-folder-name">{L(`email.${v}`)}</span>{counts[v] > 0 && <span className={`em-count${v === 'drafts' || v === 'starred' ? ' plain' : ''}`}>{counts[v]}</span>}
            </button>
          ))}
        </aside>

        <section className={`em-list${sel.size ? ' picking' : ''}`} aria-label={search ? L('email.results', { n: rows.length }) : L(`email.${view}`)}>
          <div className="em-tools">
            <form className="em-search" role="search" title={L('email.searchHelp')} onSubmit={(e) => { e.preventDefault(); runSearch(q); }}>
              <Icon name="search" size={14} />
              <input ref={searchRef} type="search" value={q} placeholder={L('email.search')} aria-label={L('email.search')} onChange={(e) => { setQ(e.target.value); if (!e.target.value) clearSearch(); }}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); clearSearch(); e.currentTarget.blur(); } }} />
              {(q || search) && <button type="button" className="icon-pill sm" aria-label={L('email.clearSearch')} onClick={clearSearch}><Ico n="x" size={12} /></button>}
            </form>
            <select className="em-view-pick" value={view} aria-label={L('email.folders')} onChange={(e) => pickView(e.target.value)}>{VIEWS.map((v) => <option key={v} value={v}>{L(`email.${v}`)}</option>)}</select>
            <button type="button" className="icon-pill em-new-narrow" disabled={!(accounts ?? []).some(okAccount)} aria-label={L('email.compose')} title={L('email.compose')} onClick={() => act.compose({ mode: 'new' })}><Ico n="pencil" size={15} /></button>
          </div>
          {!noAccounts && (
            <div className="em-bar">
              <label className="em-pick-all" title={L(all === 'all' ? 'email.selectNone' : 'email.selectAll')}>
                <input type="checkbox" className="em-box" checked={all === 'all'} disabled={!rows.length} ref={(el) => { if (el) el.indeterminate = all === 'some'; }} aria-label={L('email.selectAll')} onChange={() => setSel(all === 'all' ? new Set() : new Set(keys))} />
              </label>
              {sel.size ? <>
                <span className="em-bar-n">{L('email.picked', { n: sel.size })}</span>
                {b.read.length > 0 && <button type="button" className="icon-pill" title={L('email.markRead')} aria-label={L('email.markRead')} onClick={done(() => act.read(b.read, false))}><Ico n="mailOpen" size={15} /></button>}
                {b.unread.length > 0 && <button type="button" className="icon-pill" title={L('email.markUnread')} aria-label={L('email.markUnread')} onClick={done(() => act.read(b.unread, true))}><Icon name="mail" size={15} /></button>}
                {b.star.length > 0 && <button type="button" className="icon-pill" title={L('email.star')} aria-label={L('email.star')} onClick={done(() => act.star(b.star, true))}><Ico n="star" size={15} /></button>}
                {b.unstar.length > 0 && <button type="button" className="icon-pill" title={L('email.unstar')} aria-label={L('email.unstar')} onClick={done(() => act.star(b.unstar, false))}><Ico n="star" size={15} fill /></button>}
                {b.archive.length > 0 && <button type="button" className="icon-pill" title={L('email.archiveIt')} aria-label={L('email.archiveIt')} onClick={done(() => act.archive(b.archive))}><Icon name="archive" size={15} /></button>}
                {b.restore.length > 0 && <button type="button" className="icon-pill" title={L('email.restore')} aria-label={L('email.restore')} onClick={done(() => act.restore(b.restore))}><Icon name="refresh" size={15} /></button>}
                {view === 'trash' && !search && b.restore.length > 0 && <button type="button" className="btn sm pill btn-danger-soft" onClick={() => askPurge(b.restore)}>{L('email.purge')}</button>}
                {b.trash.length > 0 && <button type="button" className="icon-pill" title={L('email.trashIt')} aria-label={L('email.trashIt')} onClick={done(() => act.trash(b.trash))}><Icon name="trash" size={15} /></button>}
              </> : <>
                <button type="button" className={`icon-pill${loading ? ' spin' : ''}`} disabled={loading} aria-label={L('email.refresh')} title={checked ? `${L('email.refresh')} · ${L('email.checked', { when: fmtShort(new Date(checked).toISOString(), lang) })}` : L('email.refresh')} onClick={() => setAgain((n) => n + 1)}><Icon name="refresh" size={15} /></button>
                <span className="em-spacer" />
                {view === 'trash' && !search && rows.length > 0 && <button type="button" className="em-link-btn danger" onClick={() => askPurge(null)}>{L('email.emptyTrash')}</button>}
              </>}
            </div>
          )}
          {needScope.length > 0 && <div className="em-band"><span className="em-acct-dot ask" /><span>{L('email.scopeBand')}</span><button type="button" className="btn sm pill" onClick={() => startConnect(needScope[0])}>{L('email.addScope')}</button></div>}
          {expired.length > 0 && <div className="em-band warn"><span className="em-acct-dot ask" /><span>{L('email.expired')}</span><button type="button" className="btn sm pill" onClick={() => startConnect(expired[0])}>{L('email.reconnect')}</button></div>}
          {failN > 0 && rows.length > 0 && <div className="em-band warn" role="alert"><span>{L('email.someFail', { n: failN })}</span><button type="button" className="btn sm pill" onClick={() => setAgain((n) => n + 1)}>{L('email.retry')}</button></div>}
          {view === 'trash' && !search && rows.length > 0 && <p className="em-state">{L('email.trashNote')}</p>}
          {search && <p className="em-state" role="status">{search.busy ? L('email.searching') : L('email.results', { n: rows.length })}{search.some && !search.busy ? ` · ${L('email.searchSome')}` : ''}</p>}
          <div className="em-rows" ref={listRef} role="listbox" aria-multiselectable="true"
            onScroll={(e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 600 && drawn.length < rows.length) setShown((n) => n + PAGE_ROWS); }}>
            {noAccounts ? <ConnectPanel L={L} supported={supported} busy={connect.busy} waiting={connect.waiting} onConnect={() => startConnect()} />
              : accounts === null || (loading && !rows.length) ? <div className="em-skels" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="em-skel"><span className="em-skel-av" /><span className="em-skel-lines"><span /><span /><span /></span></div>)}</div>
                : rows.length ? drawn.map((m) => <MailRow key={m.id} m={m} active={m.id === openId} on={sel.has(m.id)} tag={multi && pick === 'all' ? tags.get(m.account) : null} onOpen={open} onPick={onPick} onStar={onStar} L={L} lang={lang} />)
                  : failN > 0 && !search ? <div className="em-fail"><p>{L('email.someFail', { n: failN })}</p><button type="button" className="btn sm pill" onClick={() => setAgain((n) => n + 1)}><Icon name="refresh" size={13} /> {L('email.retry')}</button></div>
                    : <p className="em-empty">{search ? (search.busy ? L('email.searching') : L('email.noResults')) : L('email.empty')}</p>}
          </div>
          <div className="em-resize" role="separator" aria-orientation="vertical" aria-label={L('email.folders')} onPointerDown={drag} />
        </section>

        <section className="em-reader">
          <Reader client={client} m={cur} mails={mails} accounts={accounts ?? []} L={L} lang={lang} act={act} onBack={() => setOpenId(null)} />
        </section>
      </div>

      {compose && <Compose key={compose.n} ws={ws} spec={compose} client={client} mails={mails} accounts={accounts ?? []} L={L} lang={lang} notify={notify}
        onClose={() => setCompose(null)} reload={(v) => { if (view === v) pull(v); else if (sample) pull(v); }} />}
      {ask && (
        <ConfirmModal busy={askBusy} onClose={() => !askBusy && setAsk(null)} onConfirm={runAsk} tone="danger"
          title={ask.kind === 'disconnect' ? L('email.disconnectTitle', { addr: ask.account.address }) : L('email.deleteDraftTitle')}
          description={ask.kind === 'disconnect' ? L('email.disconnectBody') : L('email.deleteDraftBody')}
          confirmLabel={ask.kind === 'disconnect' ? L('email.disconnect') : L('email.deleteDraft')} />
      )}
      {gate && (
        <ConfirmModal onClose={() => gate.resolve(false)} onConfirm={() => gate.resolve(true)} tone={gate.tone} title={gate.title}
          description={gate.pre ? <span className="em-confirm-text">{gate.body}</span> : gate.body} confirmLabel={gate.label} />
      )}
      {toast && <div className="em-toast" role="status" key={toast.k}><span>{toast.text}</span>{toast.undo && <button type="button" className="em-link-btn" onClick={() => { toast.undo(); setToast(null); }}>{L('email.undo')}</button>}</div>}
    </div>
  );
}

export default function EmailPage({ params }) {
  const { ws } = use(params);
  return <Suspense fallback={null}><EmailInner ws={ws} /></Suspense>;
}
