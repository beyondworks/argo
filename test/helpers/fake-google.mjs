// 엄격한 가짜 구글(OAuth 토큰·사용자 정보·철회 + Gmail REST + Calendar REST) — 메일·캘린더 시험 전용. 실제 구글은 부르지 않는다.
// 엄격함: 모르는 경로·메서드는 404로 답하고 unexpected에 남긴다, Bearer 토큰·범위·필수 쿼리를 검사한다, PKCE·redirect_uri·client secret을 검사한다.
// 사용자마다 메일함·캘린더가 따로다(계정 섞임 검사용). 시험이 상태를 바꾸는 손잡이: rate(사용자 → 초), expireAll(), revoke(사용자).
import http from 'node:http';
import { createHash } from 'node:crypto';

const DAY = 86400e3, KST = 9 * 3600e3;
const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
const gErr = (res, status, message, extra = {}) => json(res, status, { error: { code: status, message, ...extra } });
const SCOPE_MAIL = 'https://www.googleapis.com/auth/gmail.modify', SCOPE_FULL = 'https://mail.google.com/', SCOPE_CAL = 'https://www.googleapis.com/auth/calendar';

export async function startFakeGoogle({ clientId = 'cid.apps.googleusercontent.com', clientSecret = 'GOCSPX-fake-secret' } = {}) {
  const st = {
    users: new Map(),          // email → { email, sub, name, mail: {...}, cal: {...} }
    codes: new Map(),          // code → { email, scopes, challenge, redirect }
    refresh: new Map(),        // refresh token → { email, scopes, revoked }
    access: new Map(),         // access token → { email, scopes, dead }
    reqs: [], unexpected: [], rate: new Map(), revoked: [], seq: 0,
  };
  const nid = (p) => `${p}${(++st.seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  function user(email, { name = email.split('@')[0] } = {}) {
    if (st.users.has(email)) return st.users.get(email);
    const u = { email, sub: `sub-${email}`, name,
      mail: { msgs: new Map(), drafts: new Map(), history: [], historyId: 1000, minHistory: 1000 },
      cal: { list: new Map(), events: new Map() } }; // events: calId → Map(id → event)
    u.cal.list.set(email, { id: email, summary: email, primary: true, accessRole: 'owner', colorId: '3' });
    u.cal.events.set(email, new Map());
    st.users.set(email, u);
    return u;
  }
  const bump = (u, rec) => { u.mail.historyId += 1; u.mail.history.push({ id: String(u.mail.historyId), ...rec }); };
  function addMessage(email, { id = nid('m'), threadId, labels = ['INBOX', 'UNREAD'], from = 'Kim <kim@example.com>', to = email, subject = '제목', text = '본문', html = null, at = Date.now(), attachments = [] } = {}) {
    const u = user(email);
    const parts = [{ mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }];
    if (html) parts.push({ mimeType: 'text/html', body: { data: Buffer.from(html).toString('base64url') } });
    for (const a of attachments) parts.push({ mimeType: a.type, filename: a.name, body: { attachmentId: a.id, size: a.data.length }, _data: a.data });
    const m = { id, threadId: threadId ?? id, labelIds: [...labels], snippet: text.slice(0, 80), internalDate: String(at),
      payload: { mimeType: attachments.length ? 'multipart/mixed' : 'multipart/alternative', headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@x>` }], parts } };
    u.mail.msgs.set(id, m);
    bump(u, { messagesAdded: [{ message: { id, labelIds: m.labelIds } }] });
    return m;
  }
  const meta = (m) => ({ id: m.id, threadId: m.threadId, labelIds: m.labelIds, snippet: m.snippet, internalDate: m.internalDate, payload: { mimeType: m.payload.mimeType, headers: m.payload.headers } });
  const full = (m) => ({ ...m, payload: { ...m.payload, parts: m.payload.parts.map(({ _data, ...p }) => p) } });

  function issue(email, scopes) {
    const access = `ya29.${nid('a')}`, refresh = `1//${nid('r')}`;
    st.access.set(access, { email, scopes });
    st.refresh.set(refresh, { email, scopes, revoked: false });
    return { access, refresh };
  }
  /** 시험이 손으로 만든 토큰(커넥터 기록 시드용) */
  function mint(email, scopes) { user(email); return issue(email, scopes); }
  /** 동의 화면 흉내 — 인가 주소에서 state·redirect·challenge를 읽고 코드를 만든다. 반환 콜백 주소 */
  function authorize(authUrl, email, { grant = null } = {}) {
    const u = new URL(authUrl);
    const q = u.searchParams;
    if (q.get('client_id') !== clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || q.get('access_type') !== 'offline') throw new Error('bad auth url');
    user(email);
    const want = q.get('scope').split(' ').filter((s) => s.startsWith('https://'));
    const prior = [...st.refresh.values()].filter((r) => r.email === email && !r.revoked).flatMap((r) => r.scopes);
    const scopes = [...new Set([...(grant ?? want), ...(q.get('include_granted_scopes') === 'true' ? prior : [])])];
    const code = nid('code');
    st.codes.set(code, { email, scopes, challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
    return `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state') })}`;
  }

  // ── 반복 일정 회차(가짜 구글이 아는 부분집합: DAILY·WEEKLY·MONTHLY + INTERVAL + UNTIL, COUNT는 DAILY만) ──
  function occurrences(ev, lo, hi) {
    const rr = (ev.recurrence ?? []).find((l) => l.startsWith('RRULE:'));
    if (!rr) return [];
    const kv = Object.fromEntries(rr.slice(6).split(';').map((p) => p.split('=')));
    const allDay = !!ev.start.date;
    const s0 = allDay ? Date.parse(`${ev.start.date}T00:00:00Z`) - KST : Date.parse(ev.start.dateTime);
    const len = (allDay ? Date.parse(`${ev.end.date}T00:00:00Z`) - KST : Date.parse(ev.end.dateTime)) - s0;
    const n = Number(kv.INTERVAL ?? 1);
    let untilMs = Infinity;
    if (kv.UNTIL) untilMs = kv.UNTIL.length === 8 ? Date.parse(`${kv.UNTIL.slice(0, 4)}-${kv.UNTIL.slice(4, 6)}-${kv.UNTIL.slice(6)}T00:00:00Z`) - KST + DAY - 1 : Date.parse(`${kv.UNTIL.slice(0, 4)}-${kv.UNTIL.slice(4, 6)}-${kv.UNTIL.slice(6, 8)}T${kv.UNTIL.slice(9, 11)}:${kv.UNTIL.slice(11, 13)}:${kv.UNTIL.slice(13, 15)}Z`);
    const ex = new Set((ev.recurrence ?? []).filter((l) => l.startsWith('EXDATE')).flatMap((l) => l.slice(l.indexOf(':') + 1).split(',')).map((v) => (v.length === 8 ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : kstDay(Date.parse(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(9, 11)}:${v.slice(11, 13)}:${v.slice(13, 15)}Z`)))));
    const out = [];
    const count = kv.COUNT ? Number(kv.COUNT) : Infinity;
    for (let k = 0, made = 0; k < 2000 && made < count; k++) {
      let s;
      if (kv.FREQ === 'MONTHLY') {
        const d0 = kstDay(s0); const [y, m, dom] = d0.split('-').map(Number); const i = y * 12 + m - 1 + k * n; const yy = Math.floor(i / 12), mm = (i % 12) + 1;
        const dim = new Date(Date.UTC(yy, mm, 0)).getUTCDate(); if (dom > dim) continue;
        s = s0 + (Date.parse(`${yy}-${String(mm).padStart(2, '0')}-${String(dom).padStart(2, '0')}T00:00:00Z`) - Date.parse(`${d0}T00:00:00Z`));
      } else s = s0 + k * n * (kv.FREQ === 'WEEKLY' ? 7 : 1) * DAY;
      if (s > untilMs || s >= hi) break;
      made++;
      const day = kstDay(s);
      if (ex.has(day)) continue;
      if (s + len > lo) out.push({ s, len, day });
    }
    return out;
  }
  const instId = (ev, s) => `${ev.id}_${ev.start.date ? kstDay(s).replaceAll('-', '') : utcStamp(s)}`;
  const span = (ev) => [ev.start.date ? Date.parse(`${ev.start.date}T00:00:00Z`) - KST : Date.parse(ev.start.dateTime), ev.end.date ? Date.parse(`${ev.end.date}T00:00:00Z`) - KST : Date.parse(ev.end.dateTime)];
  function instancesOf(evs, master, lo, hi) {
    const out = [];
    const exc = [...evs.values()].filter((e) => e.recurringEventId === master.id);
    for (const o of occurrences(master, -Infinity, hi)) {
      const id = instId(master, o.s);
      const x = exc.find((e) => e.id === id);
      if (x) { if (x.status !== 'cancelled') { const [a, b] = span(x); if (a < hi && b > lo) out.push(x); } continue; }
      if (!(o.s < hi && o.s + o.len > lo)) continue;
      const t = (ms) => (master.start.date ? { date: kstDay(ms) } : { dateTime: new Date(ms).toISOString(), timeZone: master.start.timeZone });
      out.push({ ...master, id, recurrence: undefined, recurringEventId: master.id, originalStartTime: t(o.s), start: t(o.s), end: t(o.s + o.len) });
    }
    return out;
  }
  /** 시험의 정답 — 그 캘린더에서 창 안의 실제 회차(취소 제외) [{ day, title }] */
  function truth(email, calId, lo, hi) {
    const evs = user(email).cal.events.get(calId);
    const out = [];
    for (const e of evs.values()) {
      if (e.recurringEventId) continue;
      if (e.recurrence?.length) for (const i of instancesOf(evs, e, lo, hi)) out.push({ start: span(i)[0], title: i.summary });
      else { const [a, b] = span(e); if (a < hi && b > lo) out.push({ start: a, title: e.summary }); }
    }
    return out.sort((x, y) => x.start - y.start || x.title.localeCompare(y.title));
  }

  async function handle(req, res) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const u = new URL(req.url, 'http://x');
    const p = u.pathname, q = u.searchParams, M = req.method;
    const auth = req.headers.authorization ?? '';
    st.reqs.push({ method: M, path: p, search: u.search, auth, body: raw.toString('utf8').slice(0, 4000) });
    const bodyJson = () => { try { return JSON.parse(raw.toString('utf8') || '{}'); } catch { return null; } };
    const miss = () => { st.unexpected.push(`${M} ${p}${u.search}`); return gErr(res, 404, `no route ${M} ${p}`); };

    // ── OAuth ──
    if (p === '/token' && M === 'POST') {
      const f = new URLSearchParams(raw.toString('utf8'));
      if (f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret) return json(res, 401, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        const c = st.codes.get(f.get('code'));
        st.codes.delete(f.get('code'));
        if (!c || c.redirect !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json(res, 400, { error: 'invalid_grant' });
        const t = issue(c.email, c.scopes);
        return json(res, 200, { access_token: t.access, refresh_token: t.refresh, expires_in: 3599, token_type: 'Bearer', scope: ['openid', 'https://www.googleapis.com/auth/userinfo.email', ...c.scopes].join(' ') });
      }
      if (f.get('grant_type') === 'refresh_token') {
        const r = st.refresh.get(f.get('refresh_token'));
        if (!r || r.revoked) return json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        const access = `ya29.${nid('a')}`;
        st.access.set(access, { email: r.email, scopes: r.scopes });
        return json(res, 200, { access_token: access, expires_in: 3599, token_type: 'Bearer', scope: r.scopes.join(' ') });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (p === '/revoke' && M === 'POST') {
      const t = new URLSearchParams(raw.toString('utf8')).get('token');
      const r = st.refresh.get(t) ?? st.access.get(t);
      if (!r) return json(res, 400, { error: 'invalid_token' });
      // 구글처럼 그 사용자의 이 클라이언트 권한 전체를 끊는다
      for (const x of st.refresh.values()) if (x.email === r.email) x.revoked = true;
      for (const x of st.access.values()) if (x.email === r.email) x.dead = true;
      st.revoked.push(r.email);
      return json(res, 200, {});
    }
    // ── 이하 Bearer 필요 ──
    const tok = st.access.get(auth.replace(/^Bearer /, ''));
    if (!/^Bearer ya29\./.test(auth) || !tok || tok.dead) return gErr(res, 401, 'Invalid Credentials', { status: 'UNAUTHENTICATED' });
    const me = user(tok.email);
    const has = (...s) => s.some((x) => tok.scopes.includes(x));
    const noScope = () => gErr(res, 403, 'Request had insufficient authentication scopes.', { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] });
    const wait = st.rate.get(me.email);
    if (wait) return json(res, 429, { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }, { 'retry-after': String(wait) });
    if (p === '/userinfo' && M === 'GET') return json(res, 200, { sub: me.sub, email: me.email, email_verified: true, name: me.name });

    // ── Gmail ──
    const GM = '/gmail/v1/users/me', UP = '/upload/gmail/v1/users/me';
    if (p.startsWith(GM) || p.startsWith(UP)) {
      if (!has(SCOPE_MAIL, SCOPE_FULL)) return noScope();
      const r = p.startsWith(UP) ? p.slice(UP.length) : p.slice(GM.length);
      const box = me.mail;
      const msgOf = (id) => box.msgs.get(id);
      const relabel = (m, add = [], remove = []) => {
        const before = new Set(m.labelIds);
        m.labelIds = [...new Set([...m.labelIds.filter((l) => !remove.includes(l)), ...add])];
        const a = m.labelIds.filter((l) => !before.has(l)), d = [...before].filter((l) => !m.labelIds.includes(l));
        if (a.length) bump(me, { labelsAdded: [{ message: { id: m.id, labelIds: m.labelIds }, labelIds: a }] });
        if (d.length) bump(me, { labelsRemoved: [{ message: { id: m.id, labelIds: m.labelIds }, labelIds: d }] });
      };
      if (r === '/profile' && M === 'GET') return json(res, 200, { emailAddress: me.email, historyId: String(box.historyId) });
      if (r === '/messages' && M === 'GET') {
        if (!/^\d+$/.test(q.get('maxResults') ?? '')) return gErr(res, 400, 'maxResults required');
        let list = [...box.msgs.values()];
        const labels = q.getAll('labelIds');
        const qq = q.get('q');
        if (!q.get('includeSpamTrash')) list = list.filter((m) => !m.labelIds.includes('TRASH') && !m.labelIds.includes('SPAM'));
        if (labels.length) list = list.filter((m) => labels.every((l) => m.labelIds.includes(l)));
        if (qq === 'in:inbox is:unread') list = list.filter((m) => m.labelIds.includes('INBOX') && m.labelIds.includes('UNREAD'));
        else if (qq === 'is:starred') list = list.filter((m) => m.labelIds.includes('STARRED'));
        else if (qq?.startsWith('-in:inbox')) list = list.filter((m) => !['INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH'].some((l) => m.labelIds.includes(l)));
        else if (qq) list = list.filter((m) => JSON.stringify(m.payload.headers).includes(qq) || m.snippet.includes(qq));
        list.sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
        const start = Number(q.get('pageToken') ?? 0), n = Number(q.get('maxResults'));
        const page = list.slice(start, start + n);
        return json(res, 200, { messages: page.map((m) => ({ id: m.id, threadId: m.threadId })), ...(start + n < list.length ? { nextPageToken: String(start + n) } : {}), resultSizeEstimate: list.length });
      }
      let m;
      if ((m = /^\/messages\/([^/]+)$/.exec(r)) && M === 'GET') {
        const x = msgOf(m[1]); if (!x) return gErr(res, 404, 'Requested entity was not found.');
        const f = q.get('format');
        if (!['metadata', 'full', 'minimal'].includes(f)) return gErr(res, 400, 'format');
        return json(res, 200, f === 'full' ? full(x) : f === 'minimal' ? { id: x.id, threadId: x.threadId, labelIds: x.labelIds } : meta(x));
      }
      if ((m = /^\/messages\/([^/]+)\/modify$/.exec(r)) && M === 'POST') {
        const x = msgOf(m[1]); if (!x) return gErr(res, 404, 'not found');
        const b = bodyJson(); if (!b || !Array.isArray(b.addLabelIds) || !Array.isArray(b.removeLabelIds)) return gErr(res, 400, 'labels');
        relabel(x, b.addLabelIds, b.removeLabelIds); return json(res, 200, meta(x));
      }
      if ((m = /^\/messages\/([^/]+)\/(trash|untrash)$/.exec(r)) && M === 'POST') {
        const x = msgOf(m[1]); if (!x) return gErr(res, 404, 'not found');
        if (m[2] === 'trash') relabel(x, ['TRASH'], []); else relabel(x, [], ['TRASH']);
        return json(res, 200, meta(x));
      }
      if ((m = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(r)) && M === 'GET') {
        const x = msgOf(m[1]); const part = x?.payload.parts.find((pp) => pp.body?.attachmentId === m[2]);
        if (!part) return gErr(res, 404, 'not found');
        return json(res, 200, { data: Buffer.from(part._data).toString('base64url'), size: part._data.length });
      }
      if (r === '/messages/batchDelete' && M === 'POST') {
        if (!has(SCOPE_FULL)) return noScope();
        for (const id of bodyJson()?.ids ?? []) if (box.msgs.delete(id)) bump(me, { messagesDeleted: [{ message: { id } }] });
        res.writeHead(204); return res.end();
      }
      if (r === '/labels/TRASH' && M === 'GET') return json(res, 200, { id: 'TRASH', messagesTotal: [...box.msgs.values()].filter((x) => x.labelIds.includes('TRASH')).length });
      if (r === '/history' && M === 'GET') {
        const since = Number(q.get('startHistoryId'));
        if (!q.get('startHistoryId') || !Number.isFinite(since)) return gErr(res, 400, 'startHistoryId required');
        if (since < box.minHistory) return gErr(res, 404, 'Requested entity was not found.');
        return json(res, 200, { history: box.history.filter((h) => Number(h.id) > since), historyId: String(box.historyId) });
      }
      const rawOf = (b) => (b?.raw ? Buffer.from(b.raw, 'base64url').toString('utf8') : b?.message?.raw ? Buffer.from(b.message.raw, 'base64url').toString('utf8') : null);
      if (r === '/messages/send' && M === 'POST') {
        const b = bodyJson(); const mime = rawOf(b);
        if (!mime || !/^From: /m.test(mime) || !/^To: /m.test(mime)) return gErr(res, 400, 'Invalid To header');
        const subject = /^Subject: (.*)$/m.exec(mime)?.[1] ?? '';
        const sent = addMessage(me.email, { labels: ['SENT'], from: /^From: (.*)$/m.exec(mime)[1], to: /^To: (.*)$/m.exec(mime)[1], subject, text: 'sent', ...(b.threadId ? { threadId: b.threadId } : {}) });
        sent._raw = mime;
        return json(res, 200, { id: sent.id, threadId: sent.threadId, labelIds: sent.labelIds });
      }
      if (r === '/drafts' && M === 'GET') return json(res, 200, { drafts: [...box.drafts.values()].map((d) => ({ id: d.id, message: { id: d.mid } })) });
      if (r === '/drafts' && M === 'POST') {
        const mime = rawOf(bodyJson()); if (!mime) return gErr(res, 400, 'raw');
        const msg = addMessage(me.email, { labels: ['DRAFT'], subject: /^Subject: (.*)$/m.exec(mime)?.[1] ?? '', text: 'draft' });
        const d = { id: nid('d'), mid: msg.id, mime }; box.drafts.set(d.id, d);
        return json(res, 200, { id: d.id, message: { id: msg.id, threadId: msg.threadId } });
      }
      if (r === '/drafts/send' && M === 'POST') {
        const d = box.drafts.get(bodyJson()?.id); if (!d) return gErr(res, 404, 'not found');
        box.drafts.delete(d.id); const x = msgOf(d.mid); relabel(x, ['SENT'], ['DRAFT']);
        return json(res, 200, { id: x.id, threadId: x.threadId, labelIds: x.labelIds });
      }
      if (r === '/threads' && M === 'GET') return json(res, 200, { threads: [...box.msgs.values()].map((x) => ({ id: x.threadId, snippet: x.snippet })), resultSizeEstimate: box.msgs.size });
      if ((m = /^\/threads\/([^/]+)$/.exec(r)) && M === 'GET') return json(res, 200, { id: m[1], messages: [...box.msgs.values()].filter((x) => x.threadId === m[1]).map(full) });
      if ((m = /^\/drafts\/([^/]+)$/.exec(r))) {
        const d = box.drafts.get(m[1]); if (!d) return gErr(res, 404, 'not found');
        if (M === 'DELETE') { box.drafts.delete(d.id); box.msgs.delete(d.mid); res.writeHead(204); return res.end(); }
        if (M === 'PUT') { const mime = rawOf(bodyJson()); if (!mime) return gErr(res, 400, 'raw'); d.mime = mime; return json(res, 200, { id: d.id, message: { id: d.mid } }); }
        if (M === 'GET' && q.get('format') === 'raw') return json(res, 200, { id: d.id, message: { id: d.mid, threadId: msgOf(d.mid)?.threadId, raw: Buffer.from(d.mime).toString('base64url') } });
        if (M === 'GET') return json(res, 200, { id: d.id, message: full(msgOf(d.mid)) });
      }
      return miss();
    }

    // ── Calendar ──
    const CAL = '/calendar/v3';
    if (p.startsWith(CAL)) {
      if (!has(SCOPE_CAL)) return noScope();
      const r = p.slice(CAL.length);
      if (r === '/users/me/calendarList' && M === 'GET') {
        if (q.get('minAccessRole') !== 'reader') return gErr(res, 400, 'minAccessRole');
        return json(res, 200, { items: [...me.cal.list.values()] });
      }
      if (r === '/calendars/primary' && M === 'GET') return json(res, 200, { id: me.email, timeZone: 'Asia/Seoul' });
      let m;
      if ((m = /^\/calendars\/([^/]+)\/events$/.exec(r))) {
        const calId = decodeURIComponent(m[1]); const evs = me.cal.events.get(calId);
        if (!evs) return gErr(res, 404, 'Not Found');
        if (M === 'GET') {
          if (q.get('iCalUID')) {
            const uid = q.get('iCalUID');
            const master = [...evs.values()].find((e) => e.iCalUID === uid && !e.recurringEventId);
            return json(res, 200, { items: [...evs.values()].filter((e) => e.iCalUID === uid || (master && e.recurringEventId === master.id)).filter((e) => e.status !== 'cancelled') });
          }
          if (!q.get('timeMin') || !q.get('timeMax') || q.get('singleEvents') !== 'false') return gErr(res, 400, 'timeMin/timeMax/singleEvents');
          const lo = Date.parse(q.get('timeMin')), hi = Date.parse(q.get('timeMax'));
          const items = [];
          for (const e of evs.values()) {
            const [a, b] = span(e);
            if (e.recurringEventId) { const o = e.originalStartTime.date ? Date.parse(`${e.originalStartTime.date}T00:00:00Z`) - KST : Date.parse(e.originalStartTime.dateTime); if ((o < hi && o + (b - a) > lo) || (a < hi && b > lo)) items.push(e); continue; }
            if (e.status === 'cancelled') continue;
            if (e.recurrence?.length ? a < hi : a < hi && b > lo) items.push(e);
          }
          return json(res, 200, { items });
        }
        if (M === 'POST') {
          if (me.cal.list.get(calId)?.accessRole === 'reader') return gErr(res, 403, 'Forbidden', { errors: [{ reason: 'requiredAccessLevel' }] });
          const b = bodyJson(); if (!b?.start || !b?.end || (!b.start.date && !b.start.dateTime)) return gErr(res, 400, 'start/end');
          if (b.recurrence?.length && b.start.dateTime && !b.start.timeZone) return gErr(res, 400, 'Missing time zone definition for start time.');
          const id = nid('ev');
          const e = { ...b, id, iCalUID: `${id}@google.com`, status: 'confirmed', updated: new Date().toISOString(), organizer: { email: me.email, self: true } };
          evs.set(e.id, e); return json(res, 200, e);
        }
      }
      if ((m = /^\/calendars\/([^/]+)\/events\/([^/]+)\/instances$/.exec(r)) && M === 'GET') {
        const evs = me.cal.events.get(decodeURIComponent(m[1])); const master = evs?.get(decodeURIComponent(m[2]));
        if (!master) return gErr(res, 404, 'Not Found');
        if (!q.get('timeMin') || !q.get('timeMax')) return gErr(res, 400, 'timeMin/timeMax');
        return json(res, 200, { items: instancesOf(evs, master, Date.parse(q.get('timeMin')), Date.parse(q.get('timeMax'))) });
      }
      if ((m = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(r))) {
        const calId = decodeURIComponent(m[1]), id = decodeURIComponent(m[2]);
        const evs = me.cal.events.get(calId); if (!evs) return gErr(res, 404, 'Not Found');
        const ro = me.cal.list.get(calId)?.accessRole === 'reader';
        let e = evs.get(id);
        // 회차 id(<원본>_<시각>) — 처음 고치거나 지우면 예외 일정이 생긴다
        if (!e && /_/.test(id)) {
          const master = evs.get(id.slice(0, id.lastIndexOf('_')));
          const inst = master && instancesOf(evs, master, -Infinity, Infinity).find((x) => x.id === id);
          if (inst) e = inst;
        }
        if (!e || e.status === 'cancelled') return gErr(res, 404, 'Not Found');
        if (M === 'GET') return json(res, 200, e);
        if (ro) return gErr(res, 403, 'Forbidden', { errors: [{ reason: 'requiredAccessLevel' }] });
        if (M === 'DELETE') {
          if (e.recurringEventId) evs.set(e.id, { ...e, status: 'cancelled' });
          else { evs.delete(e.id); for (const [k, x] of evs) if (x.recurringEventId === e.id) evs.delete(k); }
          res.writeHead(204); return res.end();
        }
        const b = bodyJson(); if (!b) return gErr(res, 400, 'body');
        if (M === 'PATCH' || M === 'PUT') {
          const next = M === 'PUT' ? { ...b, id: e.id, recurringEventId: e.recurringEventId, originalStartTime: e.originalStartTime } : { ...e, ...b };
          if (!next.start || !next.end) return gErr(res, 400, 'start/end');
          if (next.recurrence?.length && next.start.dateTime && !next.start.timeZone) return gErr(res, 400, 'Missing time zone definition for start time.');
          if (M === 'PUT' && !b.recurrence) delete next.recurrence;
          next.status = 'confirmed'; next.updated = new Date().toISOString();
          evs.set(e.id, next); return json(res, 200, next);
        }
      }
      return miss();
    }
    return miss();
  }

  const srv = http.createServer((req, res) => { handle(req, res).catch((e) => { st.unexpected.push(`throw ${e?.message}`); try { gErr(res, 500, 'fake error'); } catch { /* 닫힘 */ } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    base, st, user, addMessage, mint, authorize, truth, clientId, clientSecret,
    endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, userinfo: `${base}/userinfo`, gmail: `${base}/gmail/v1/users/me`, gmailUpload: `${base}/upload/gmail/v1/users/me`, calendar: `${base}/calendar/v3` },
    expireAll() { for (const a of st.access.values()) a.dead = true; },
    revoke(email) { for (const x of st.refresh.values()) if (x.email === email) x.revoked = true; for (const x of st.access.values()) if (x.email === email) x.dead = true; },
    close: () => new Promise((r) => srv.close(r)),
  };
}
