'use client';
// 설정 › 비밀 값 — 에이미 설정 › 도구 › 비밀 값(VaultSettings.tsx)과 같은 줄(유건 2026-12-09 「비밀 값에는 lean-key 내장 시켜서 붙여주고」).
// 값은 이 화면을 지나가지 않는다: 추가·값 바꾸기는 서버가 운영체제 입력 창을 띄우고(#1237 — lean-key는 값을 다른 프로그램에 넘기는 길이 없어
// 같은 방식의 맥 비밀번호 창으로 받는다), 화면은 이름·범위·시각·끝 4자(서버가 줄 때만)와 결과(saved·cancelled·failed)만 받는다.
// 지우기는 확인 창(ConfirmModal)을 거친다(브라우저 기본 확인 창 금지 규칙). 서버가 없으면 「이 버전은 … 제공하지 않아요」 한 줄만 보인다.
import { useCallback, useEffect, useState } from 'react';
import { Icon, Spinner, Skeleton, ConfirmModal, api, imeGuard, timeAgo } from '../../../ui';
import { useLang } from '../../../i18n';
import { secretDesc, validSecretName, normalizeSecretName, josa, secretResultView } from './secrets-view.mjs';

function ScopeEditor({ value, agents, onSave, onCancel }) {
  const { t } = useLang();
  const [all, setAll] = useState(value?.kind !== 'some');
  const [picked, setPicked] = useState(value?.kind === 'some' ? value.agents ?? [] : []);
  const flip = (id) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  return (
    <div className="vault-scope">
      <p className="set-row-desc vault-scope-help">{t('secrets.scopeHelp')}</p>
      <label className="vault-check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('secrets.scope.all')}</label>
      {!all && agents.map((a) => (
        <label key={a.slug} className="vault-check"><input type="checkbox" checked={picked.includes(a.slug)} onChange={() => flip(a.slug)} /> {a.name}</label>
      ))}
      <div className="vault-scope-foot">
        <button type="button" className="btn sm pill ghost" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="btn sm pill btn-primary" onClick={() => onSave(all ? { kind: 'all' } : { kind: 'some', agents: picked })}>{t('settings.save')}</button>
      </div>
    </div>
  );
}

export default function SecretsCard({ ws, agents = [] }) {
  const { t, lang } = useLang();
  const [data, setData] = useState(null); // null = 읽는 중, false = 이 서버에 기능 없음
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [removing, setRemoving] = useState('');

  const load = useCallback(() => api(`/api/companies/${ws}/secrets`)
    .then((d) => setData({ available: d?.available !== false, secrets: d?.secrets ?? [], requests: d?.requests ?? [] }))
    .catch(() => setData(false)), [ws]);
  useEffect(() => { load(); }, [load]);

  // 입력 창은 서버가 띄우고, 사용자가 저장·취소할 때까지 이 요청이 기다린다(결과: saved | cancelled | failed, 요청 채우기는 granted).
  const show = (v) => { const line = v.text ?? (v.key ? t(v.key) : ''); if (v.ok) setNote(line); else setErr(line); };
  async function run(key, body, done) {
    if (busy) return;
    setBusy(key); setErr(''); setNote('');
    try {
      const d = await api(`/api/companies/${ws}/secrets`, body);
      const v = secretResultView(d);
      show(v);
      if (v.ok) done?.();
      await load();
    } catch (e) {
      // 409 = 입력 창을 띄울 수 없음({result:'failed', why}) — 서버 일반 문구 대신 화면 문구로
      if (e?.data?.result) show(secretResultView(e.data));
      else setErr(String(e?.message || e) || t('secrets.err'));
    } finally { setBusy(''); }
  }

  const who = new Map(agents.map((a) => [a.slug, a.name]));
  const scopeText = (s) => (s?.kind === 'some'
    ? (s.agents ?? []).map((id) => who.get(id) ?? t('secrets.scope.gone')).join(', ') || t('secrets.scope.none')
    : t('secrets.scope.all'));
  const nameOk = validSecretName(name);

  if (data === null) return <div className="card set-card"><div className="set-row"><Skeleton h={40} /></div></div>;
  if (data === false) return (
    <div className="card set-card"><div className="set-row"><div className="set-row-text"><div className="set-row-desc">{t('secrets.unsupported')}</div></div></div></div>
  );

  return (
    <>
      {data.requests.length > 0 && (
        <div className="card set-card">
          {data.requests.map((r) => (
            <div key={`${r.agent}:${r.name}`} className="set-row secret-req">
              <Icon name="key" size={14} className="secret-req-icon" />
              <div className="set-row-text">
                <div className="set-row-title">{t('secrets.request', { who: who.get(r.agent) ?? r.agent ?? t('secrets.someone'), whoGa: josa(who.get(r.agent) ?? r.agent ?? t('secrets.someone'), '이', '가'), name: r.name, nameReul: josa(r.name, '을', '를') })}</div>
                <div className="set-row-desc">{busy === `q${r.name}` ? t('secrets.waiting') : r.at ? timeAgo(r.at, lang) : ''}</div>
              </div>
              <div className="set-row-ctl">
                <button type="button" className="btn sm pill ghost" disabled={!!busy} onClick={() => run(`x${r.name}`, { action: 'dismiss-request', name: r.name, agent: r.agent })}>
                  {busy === `x${r.name}` ? <Spinner size={12} /> : t('secrets.dismiss')}
                </button>
                <button type="button" className="btn sm pill btn-primary" disabled={!!busy || !data.available} onClick={() => run(`q${r.name}`, { action: 'add', name: r.name, agent: r.agent })}>
                  {busy === `q${r.name}` ? <Spinner size={12} /> : t('secrets.fill')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="card set-card">
        {!data.available && (
          <div className="set-row"><div className="set-row-text"><div className="set-row-desc tone-danger">{t('secrets.noInput')}</div></div></div>
        )}
        {data.secrets.length === 0 && (
          <div className="set-row"><div className="set-row-text"><div className="set-row-desc">{t('secrets.empty')}</div></div></div>
        )}
        {data.secrets.map((x) => (
          <div key={x.name} className="set-row vault-row">
            <div className="set-row-text">
              <div className="set-row-title mono">
                {x.name}
                {x.stored === false && <span className="set-badge warn">{t('secrets.noValue')}</span>}
                {x.connectorOnly && <span className="set-badge">{t('secrets.connectorOnly')}</span>}
              </div>
              <div className="set-row-desc">{secretDesc(x, { scope: scopeText(x.scope), t, ago: (v) => timeAgo(v, lang) })}</div>
              {editing === x.name && (
                <ScopeEditor value={x.scope} agents={agents} onCancel={() => setEditing('')}
                  onSave={(scope) => run(`s${x.name}`, { action: 'scope', name: x.name, scope }, () => setEditing(''))} />
              )}
            </div>
            <div className="set-row-ctl vault-actions">
              {!x.connectorOnly && <button type="button" className="btn sm pill ghost" aria-expanded={editing === x.name} onClick={() => setEditing(editing === x.name ? '' : x.name)}>{t('secrets.scope')}</button>}
              <button type="button" className="icon-pill" aria-label={t('secrets.replaceOf', { name: x.name })} title={t('secrets.replace')} disabled={!!busy || !data.available}
                onClick={() => run(`r${x.name}`, { action: 'replace', name: x.name })}>
                {busy === `r${x.name}` ? <Spinner size={12} /> : <Icon name="edit" size={14} />}
              </button>
              <button type="button" className="icon-pill" aria-label={t('secrets.removeOf', { name: x.name })} title={t('secrets.remove')} disabled={!!busy}
                onClick={() => setRemoving(x.name)}>
                <Icon name="trash" size={14} />
              </button>
            </div>
          </div>
        ))}
        {adding ? (
          <form className="set-row secret-add" onSubmit={(e) => { e.preventDefault(); if (nameOk) run('add', { action: 'add', name: normalizeSecretName(name), label: label.trim() || undefined }, () => { setAdding(false); setName(''); setLabel(''); }); }}>
            <div className="set-row-text">
              <div className="secret-add-fields">
                <input className="set-input mono" autoFocus value={name} placeholder="OPENWEATHER_API_KEY" aria-label={t('secrets.name')}
                  onChange={(e) => setName(normalizeSecretName(e.target.value))} {...imeGuard} />
                <input className="set-input" value={label} placeholder={t('secrets.labelPh')} aria-label={t('secrets.label')}
                  onChange={(e) => setLabel(e.target.value)} {...imeGuard} />
              </div>
              <div className="set-row-desc">{busy === 'add' ? t('secrets.waiting') : err ? <span className="tone-danger">{err}</span> : name && !nameOk ? <span className="tone-danger">{t('secrets.nameRule')}</span> : t('secrets.addHelp')}</div>
            </div>
            <div className="set-row-ctl vault-actions">
              <button type="button" className="btn sm pill ghost" disabled={busy === 'add'} onClick={() => { setAdding(false); setName(''); setLabel(''); }}>{t('common.cancel')}</button>
              <button type="submit" className="btn sm pill btn-primary" disabled={!nameOk || !!busy || !data.available}>
                {busy === 'add' ? <Spinner size={12} /> : <><Icon name="key" size={12} /> {t('secrets.openWindow')}</>}
              </button>
            </div>
          </form>
        ) : (
          <div className="set-row set-row-foot">
            <button type="button" className="btn sm pill" disabled={!data.available} onClick={() => setAdding(true)}><Icon name="plus" size={12} /> {t('secrets.add')}</button>
            {(note || err) && <span className={`set-row-desc${err ? ' tone-danger' : ''}`}>{err || note}</span>}
          </div>
        )}
      </div>
      {removing && (
        <ConfirmModal title={t('secrets.removeTitle', { name: removing, nameReul: josa(removing, '을', '를') })} description={t('secrets.removeDesc')} confirmLabel={t('secrets.remove')}
          busy={busy === `d${removing}`} onClose={() => setRemoving('')}
          onConfirm={() => run(`d${removing}`, { action: 'remove', name: removing }, () => setRemoving(''))} />
      )}
    </>
  );
}
