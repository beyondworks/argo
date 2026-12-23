'use client';
// 러너 실행기(CLI) 한 줄 — 지금 버전, 새 버전이 있으면 업데이트, 되돌리기, 모델 목록 다시 받기. runner-connect.jsx의 러너 행이 그린다.
import { useEffect, useRef, useState } from 'react';
import { Spinner, api } from './ui';
import { useLang } from './i18n';

export const TOOL_RUNNERS = ['claude', 'claude-api', 'codex', 'antigravity'];
const KNOWN_ERRORS = ['incompatible', 'hash_mismatch', 'signature_failed', 'download_failed', 'latest_failed', 'busy', 'vendor_update_failed', 'agy_changed'];

export function RunnerTool({ ws, id, tool, onReload }) {
  const { t } = useLang();
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState(null); // { ok, text }
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const running = tool?.job?.state === 'running';
  const wasRunning = useRef(false);
  // 끝난 작업의 결과는 서버 상태에서 그린다(10분) — 행을 접었다 펴거나 첫 조회 전에 끝나도 결과가 보인다
  const j = tool?.job;
  const jobNote = !j || running || Date.now() - j.at > 10 * 60_000 ? null
    : j.state === 'done' ? { ok: true, text: j.changed ? t('settings.runners.tool.done', { v: j.to ?? '' }) : t('settings.runners.tool.same') }
      : { ok: false, text: t(`settings.runners.tool.err.${KNOWN_ERRORS.includes(j.error) ? j.error : 'failed'}`) };
  const shown = note ?? jobNote;
  // 진행 중이면 2초마다 되묻고, 끝나면 모델 선택지도 다시 읽게 알린다
  useEffect(() => {
    if (running) { wasRunning.current = true; const h = setInterval(onReload, 2000); return () => clearInterval(h); }
    if (!wasRunning.current) return undefined;
    wasRunning.current = false;
    const h = setTimeout(() => window.dispatchEvent(new Event('argo:runners')), 4000); // 새 모델 목록은 업데이트 직후 뒤에서 받는다
    return () => clearTimeout(h);
  }, [running, tool?.job?.at]);

  async function act(action) {
    if (busy || running) return;
    setBusy(action); setNote(null);
    try {
      const r = await fetch(`/api/companies/${ws}/runner-tools`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runner: id, action }) });
      const d = await r.json().catch(() => ({}));
      if (!alive.current) return;
      if (!r.ok) setNote({ ok: false, text: t(action === 'models' ? 'settings.runners.tool.modelsFailed' : `settings.runners.tool.err.${KNOWN_ERRORS.includes(d.error) ? d.error : 'failed'}`) });
      else if (action === 'models') { setNote({ ok: true, text: t('settings.runners.tool.modelsDone', { n: d.count }) }); window.dispatchEvent(new Event('argo:runners')); }
      else if (action === 'reset') setNote({ ok: true, text: t('settings.runners.tool.resetDone') });
      onReload();
    } catch { if (alive.current) setNote({ ok: false, text: t('settings.runners.tool.err.failed') }); } finally { if (alive.current) setBusy(''); }
  }
  if (!tool?.canUpdate) return null;
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'var(--fg-2)' }}>
        <span>{t('settings.runners.tool.version', { v: tool.version ?? '?' })}
          {tool.hasUpdate ? ` · ${t('settings.runners.tool.available', { v: tool.latest })}`
            : tool.selfManaged ? '' : ` · ${t(tool.latest ? 'settings.runners.tool.latest' : 'settings.runners.tool.unknown')}`}</span>
        {(tool.hasUpdate || tool.selfManaged) && (
          <button type="button" className={tool.hasUpdate ? 'btn btn-primary sm' : 'btn sm'} disabled={!!busy || running} onClick={() => act('update')}>
            {running || busy === 'update' ? <Spinner size={12} /> : t(tool.selfManaged ? 'settings.runners.tool.updateSelf' : 'settings.runners.tool.update')}
          </button>
        )}
        <button type="button" className="btn sm" disabled={!!busy || running} onClick={() => act('models')}>
          {busy === 'models' ? <Spinner size={12} /> : t('settings.runners.tool.models')}
        </button>
        {tool.custom && !running && (
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => act('reset')}>
            {busy === 'reset' ? <Spinner size={12} /> : t('settings.runners.tool.reset')}
          </button>
        )}
      </div>
      <span role="status" style={{ fontSize: 12, color: shown && !shown.ok && !running ? 'var(--danger)' : 'var(--fg-3)' }}>
        {running ? t(`settings.runners.tool.stage.${tool.job.stage}`) : shown?.text ?? ''}
      </span>
    </div>
  );
}
