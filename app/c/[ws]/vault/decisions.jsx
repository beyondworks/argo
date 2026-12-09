'use client';
// 확인할 결정 — 에이전트가 올린 결정 후보를 사람이 확정한다(그라운드 S3·S6).
// 사람에게 보이는 그라운드는 이 화면 하나뿐이다: 트리 맨 위 「확인할 결정 N」 줄 → 오른쪽 창의 이 탭.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon, Spinner, api, timeAgo, imeGuard } from '../../../ui';
import { decisionCounts, decisionAuthor, fmtSaidAt, decisionReplacesText } from './ground-tree-calc.mjs';

export function useDecisionCounts(ws, bump, enabled = true) {
  const [counts, setCounts] = useState({ pending: 0, total: 0 });
  useEffect(() => {
    if (!enabled) { setCounts({ pending: 0, total: 0 }); return; }
    let live = true;
    const load = () => api(`/api/companies/${ws}/ground/decisions?status=pending`)
      .then((d) => { if (live) setCounts(decisionCounts(d)); })
      .catch(() => { if (live) setCounts({ pending: 0, total: 0 }); }); // 옛 서버(경로 없음)·꺼짐 — 줄을 그리지 않는다
    load();
    window.addEventListener('argo:ground', load);
    return () => { live = false; window.removeEventListener('argo:ground', load); };
  }, [ws, bump, enabled]);
  return counts;
}

export function DecisionsView({ ws, t, lang, agents = [], initialAll = false, onOpenSource, onChanged }) {
  const [all, setAll] = useState(initialAll);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(null); // 처리 중인 결정 id
  const [edit, setEdit] = useState(null); // { id, what }
  const [reject, setReject] = useState(null); // { id, reason }
  const seqRef = useRef(0);
  // 전체(status=all)를 한 번 받아 탭에서 필터링한다 — 기본 '확인할 것' 탭에서도 replaces(기존 확정 결정 id)의 원 문장을 보여 주기 위함
  const load = useCallback(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    return api(`/api/companies/${ws}/ground/decisions?status=all`)
      .then((d) => { if (seq !== seqRef.current) return; setData(d); setErr(''); })
      .catch((e) => { if (seq !== seqRef.current) return; setErr(String(e.message)); })
      .finally(() => { if (seq === seqRef.current) setLoading(false); });
  }, [ws]);
  useEffect(() => { setData(null); load(); return () => { seqRef.current += 1; }; }, [load]);
  useEffect(() => { if (initialAll) setAll(true); }, [initialAll]);
  async function act(body) {
    setBusy(body.id); setErr('');
    try {
      await api(`/api/companies/${ws}/ground/decisions`, body);
      setEdit(null); setReject(null);
      await load();
      onChanged?.();
      window.dispatchEvent(new Event('argo:ground'));
    } catch (e) { setErr(String(e.message)); } finally { setBusy(null); }
  }
  const allItems = data?.items ?? [];
  const items = all ? allItems : allItems.filter((x) => x.status === 'pending');
  const status = (s) => t(`vault.dec.status.${s}`);
  return (
    <div className="gd">
      <div className="gd-head">
        <p className="gd-lead">{t('vault.dec.lead')}</p>
        <span className="gd-seg" role="tablist">
          <button type="button" role="tab" aria-selected={!all} className={!all ? 'on' : ''} onClick={() => setAll(false)}>{t('vault.dec.pending')}</button>
          <button type="button" role="tab" aria-selected={all} className={all ? 'on' : ''} onClick={() => setAll(true)}>{t('vault.dec.all')}</button>
        </span>
      </div>
      {err && <p className="gd-err" role="alert">{err}</p>}
      {loading && data === null ? <div style={{ padding: 16 }}><Spinner /></div>
        : data === null ? null
        : data.off ? <p className="vs-msg">{t('vault.dec.off')}</p>
        : items.length === 0 ? <p className="gd-empty">{all ? t('vault.dec.noneAll') : t('vault.dec.none')}</p>
        : (
          <ul className="gd-list">
            {items.map((x) => {
              const replacesWhat = decisionReplacesText(x.replaces, allItems);
              const saidDate = x.source ? fmtSaidAt(x.source.said_at) : '';
              const who = decisionAuthor(x.by, agents);
              const when = x.at ? timeAgo(x.at, lang) : '';
              const srcLabel = x.source?.quote ? `「${x.source.quote}」` : (x.source?.rel?.split('/').pop() || '');
              return (
                <li key={x.id} className="gd-item">
                  <div className="gd-meta">
                    {x.section && <span className="gd-sec">{x.section}</span>}
                    <span>{[who, when].filter(Boolean).join(' · ')}</span>
                    {all && <span className={`gd-st ${x.status}`}>{status(x.status)}</span>}
                  </div>
                  {edit?.id === x.id ? (
                    <textarea className="gd-edit" value={edit.what} rows={3} onChange={(e) => setEdit({ id: x.id, what: e.target.value })} aria-label={t('vault.dec.editLabel')} {...imeGuard} />
                  ) : <p className="gd-what">{x.what}</p>}
                  {replacesWhat !== null && <p className="gd-note">{replacesWhat ? t('vault.dec.replaces', { what: replacesWhat }) : t('vault.dec.replacesUnknown')}</p>}
                  {x.source ? (
                    <button type="button" className="gd-src" onClick={() => onOpenSource?.(x.source.rel)} title={`${x.source.rel}${x.source.line ? `:${x.source.line}` : ''}`}>
                      <Icon name="doc" size={12} />
                      <span className="gd-quote">{srcLabel}</span>
                      {saidDate && <span className="gd-when">{saidDate}</span>}
                    </button>
                  ) : <p className="gd-note">{t('vault.dec.noSource')}</p>}
                  {x.reason && <p className="gd-note">{t('vault.dec.reason', { reason: x.reason })}</p>}
                  {reject?.id === x.id && (
                    <input className="gd-reason" value={reject.reason} placeholder={t('vault.dec.reasonPh')} onChange={(e) => setReject({ id: x.id, reason: e.target.value })} aria-label={t('vault.dec.reasonPh')} {...imeGuard} />
                  )}
                  <div className="gd-acts">
                    {x.status === 'pending' && (edit?.id === x.id ? (<>
                      <button type="button" className="vg-pill primary" disabled={busy === x.id || !edit.what.trim()} onClick={() => act({ op: 'approve', id: x.id, what: edit.what.trim() })}>{busy === x.id ? <Spinner size={12} /> : t('vault.dec.approveEdited')}</button>
                      <button type="button" className="vg-pill" onClick={() => setEdit(null)}>{t('vault.cancel')}</button>
                    </>) : reject?.id === x.id ? (<>
                      <button type="button" className="vg-pill" disabled={busy === x.id} onClick={() => act({ op: 'reject', id: x.id, ...(reject.reason.trim() ? { reason: reject.reason.trim() } : {}) })}>{busy === x.id ? <Spinner size={12} /> : t('vault.dec.rejectConfirm')}</button>
                      <button type="button" className="vg-pill" onClick={() => setReject(null)}>{t('vault.cancel')}</button>
                    </>) : (<>
                      <button type="button" className="vg-pill primary" disabled={busy === x.id} onClick={() => act({ op: 'approve', id: x.id })}>{busy === x.id ? <Spinner size={12} /> : t('vault.dec.approve')}</button>
                      <button type="button" className="vg-pill" onClick={() => { setReject(null); setEdit({ id: x.id, what: x.what ?? '' }); }}>{t('vault.dec.edit')}</button>
                      <button type="button" className="vg-pill" onClick={() => { setEdit(null); setReject({ id: x.id, reason: '' }); }}>{t('vault.dec.reject')}</button>
                    </>))}
                    {(x.status === 'confirmed' || x.status === 'approved') && !x.supersededBy && (
                      <button type="button" className="vg-pill" disabled={busy === x.id} onClick={() => act({ op: 'revert', id: x.id })}>{busy === x.id ? <Spinner size={12} /> : t('vault.dec.revert')}</button>
                    )}
                    {x.status === 'reverted' && (
                      <button type="button" className="vg-pill primary" disabled={busy === x.id} onClick={() => act({ op: 'approve', id: x.id })}>{busy === x.id ? <Spinner size={12} /> : t('vault.dec.approve')}</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}
