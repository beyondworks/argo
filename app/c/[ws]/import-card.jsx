'use client';
// 옵시디언 볼트 가져오기 카드 + 폴더 칸 — 설정 화면(일반 탭)과 기억 화면 「기억 설정」 탭이 같이 쓴다(유건 2026-12-08 「볼트 가져오기도 이 쪽에 있으면 좋지」).
// 설정 화면(settings/page.jsx)에서 그대로 옮겼다 — 동작·문구 변경 없음.
import { useEffect, useState } from 'react';
import { Icon, Spinner, api, imeGuard, isTauriApp, openFolderDialog, isFolderDialogBroken, FOLDER_DIALOG_EVENT, artifactDownload } from '../../ui';
import { useLang } from '../../i18n';
import { fieldStyle } from '../../runner-connect';

/** 폴더 지정 필드 — 데스크톱은 **버튼 하나로 Finder/탐색기**를 열고 고른 경로를 옆에 보여준다.
    경로 입력창은 웹 전용이다(브라우저는 실경로를 주지 않는다). 유건 지시 2026-07-28:
    "경로를 입력하는 창 자체가 필요 없이 버튼 누르면 finder 열려서 선택 가능해야 함".
    픽커가 실패하면(구버전 바이너리에 dialog 플러그인 부재 등) 그때만 입력창을 드러낸다 —
    감춘 채로 두면 사용자가 아무것도 못 하는 막다른 길이 된다(v0.1.32 실사고). */
export function FolderField({ value, onChange, placeholder, pickTitle, disabled }) {
  const { t } = useLang();
  const [isApp, setIsApp] = useState(false);
  const [pickerDead, setPickerDead] = useState(false); // 실패 1회 → 입력 폴백 유지
  // 다른 카드의 실패·성공을 따라간다. 세 카드가 **동시에 떠 있어** 마운트 이펙트만으론 못 배우므로
  // 이벤트도 구독한다(재검수 LOW-2 — 안 그러면 카드마다 한 번씩 헛클릭이 그대로 남는다).
  useEffect(() => {
    setIsApp(isTauriApp());
    const sync = () => setPickerDead(isFolderDialogBroken());
    sync();
    window.addEventListener(FOLDER_DIALOG_EVENT, sync);
    return () => window.removeEventListener(FOLDER_DIALOG_EVENT, sync);
  }, []);

  async function pick() {
    try {
      const d = await openFolderDialog(pickTitle);
      if (d) onChange(d); // null = 사용자 취소 — 고른 값을 지우지 않는다
    } catch { setPickerDead(true); } // 사유는 아래 폴백에서 화면에 표시(warn은 openFolderDialog가 남긴다)
  }

  if (!isApp || pickerDead) {
    return (
      <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 4 }}>
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
          {...imeGuard} style={{ ...fieldStyle, width: '100%', fontSize: 12 }} />
        {/* 데스크톱인데 입력창이 보인다 = 픽커가 죽은 것 — 말없이 바꾸면 "버튼이 사라졌다"가 된다(분리 검수 H1) */}
        {isApp && <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: 0, lineHeight: 1.5 }}>{t('common.pickerUnavailable')}</p>}
      </div>
    );
  }
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
      <button className="btn" type="button" onClick={pick} disabled={disabled} style={{ flex: 'none' }}>
        <Icon name="folder" size={13} /> {t('common.browse')}
      </button>
      <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: 11.5, overflowWrap: 'anywhere', color: value ? 'var(--fg-1)' : 'var(--fg-3)' }}>
        {value || t('common.noFolderChosen')}
      </span>
    </div>
  );
}

/** 옵시디언에서 가져오기 — 외부 볼트를 Argo 기억 구조로 증류 복사(분류 정본은 src/obsidian-import.mjs).
    흐름: 폴더 선택 → 미리보기(드라이런) → 가져오기 → 진행률(실행 중에만 1초 폴링) → 결과+미분류 안내.
    덮어쓰기가 원천 없어(충돌은 접미 번호) DangerModal 불요 — 미리보기가 실행 확인 역할을 한다. */
export function ImportCard({ ws }) {
  const { t } = useLang();
  const [src, setSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState(null);     // 드라이런 결과 — 실행 전 "몇 건이 어디로"
  const [result, setResult] = useState(null);
  const [progress, setProgress] = useState(null);
  const [err, setErr] = useState('');

  // 폴더가 바뀌면 이전 미리보기·결과는 무효 — 다른 볼트의 계획을 그대로 실행하는 사고를 막는다.
  function chooseSrc(v) { setSrc(v); setPlan(null); setResult(null); setErr(''); }

  function fail(ex) {
    const code = String(ex.message || '');
    // import 전용 코드 우선, 경로 검증 코드(workroots 재사용)는 기존 문구를 공유
    for (const k of [`settings.import.err.${code}`, `settings.workroots.err.${code}`]) {
      const m = t(k);
      if (m !== k) { setErr(m); return; }
    }
    setErr(t('settings.import.err'));
  }

  async function preview(e) {
    e.preventDefault();
    if (busy || !src.trim()) return;
    setBusy(true); setErr(''); setPlan(null); setResult(null);
    try { setPlan(await api(`/api/companies/${ws}/import/obsidian`, { src: src.trim(), dryRun: true })); }
    catch (ex) { fail(ex); }
    finally { setBusy(false); }
  }

  async function run() {
    if (busy || !plan) return;
    setBusy(true); setErr(''); setResult(null); setProgress(null);
    const poll = setInterval(async () => {
      try {
        const s = await api(`/api/companies/${ws}/import/obsidian`);
        if (s?.phase === 'copy') setProgress(s);
      } catch { /* 진행 표시는 장식 — 실패해도 임포트는 계속 */ }
    }, 1000);
    try {
      const r = await api(`/api/companies/${ws}/import/obsidian`, { src: src.trim() });
      setResult(r); setPlan(null);
    } catch (ex) { fail(ex); }
    finally { clearInterval(poll); setBusy(false); setProgress(null); }
  }

  const planVars = (x) => ({ j: x.journal, n: x.notes, f: x.files, u: x.unsorted, s: x.skipped, a: x.already });
  return (
    <div className="card" style={{ padding: 18, display: 'grid', gap: 8, alignContent: 'start' }}>
      <span className="card-title">{t('settings.import.title')}</span>
      <p style={{ fontSize: 12, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>{t('settings.import.desc')}</p>
      <form onSubmit={preview} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <FolderField value={src} onChange={chooseSrc} placeholder={t('settings.import.placeholder')}
          pickTitle={t('settings.import.pickTitle')} disabled={busy} />
        <button className="btn" type="submit" disabled={busy || !src.trim()} style={{ flex: 'none' }}>{busy && !plan ? <Spinner /> : t('settings.import.preview')}</button>
      </form>
      {plan && (
        <div style={{ display: 'grid', gap: 6 }}>
          <p style={{ fontSize: 12, color: 'var(--fg-1)', margin: 0 }}>{t('settings.import.plan', planVars(plan))}</p>
          {plan.filesItems?.length > 0 && (
            // 첨부로 "무엇이" 들어오는지 실행 전에 보여준다 — 개수만으로는 볼트 아닌 폴더를 고른
            // 오조작(문서 폴더 통째 등)을 알아챌 지점이 없다(분리 검수 HIGH-1의 UI 축)
            <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0, lineHeight: 1.6 }}>
              {t('settings.import.filesPreview', { n: plan.files })}{' '}
              <span className="mono" style={{ fontSize: 10.5, overflowWrap: 'anywhere' }}>
                {plan.filesItems.slice(0, 5).join(', ')}{plan.files > 5 ? ` … (+${plan.files - 5})` : ''}
              </span>
            </p>
          )}
          <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0 }}>{t('settings.import.planGo')}</p>
          <div>
            <button className="btn btn-primary" type="button" onClick={run} disabled={busy}>
              {busy ? <Spinner /> : t('settings.import.run')}
            </button>
          </div>
        </div>
      )}
      {progress && (
        <p style={{ fontSize: 11.5, color: 'var(--fg-2)', margin: 0 }}>{t('settings.import.progress', { done: progress.done ?? 0, total: progress.total ?? 0 })}</p>
      )}
      {err && <p style={{ fontSize: 11.5, color: 'var(--danger)', margin: 0 }}>{err}</p>}
      {result && (
        <div style={{ display: 'grid', gap: 4 }}>
          <p style={{ fontSize: 12, color: 'var(--fg-1)', margin: 0 }}>{t('settings.import.done', planVars(result))}</p>
          {result.unsorted > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--fg-2)', lineHeight: 1.6 }}>
              {t('settings.import.unsorted', { n: result.unsorted })}
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {result.unsortedItems.slice(0, 6).map((u) => (
                  <li key={u.rel} className="mono" style={{ fontSize: 10.5, overflowWrap: 'anywhere' }}>
                    {u.rel} — {t(`settings.import.reason.${u.reason}`)}
                  </li>
                ))}
              </ul>
              {result.unsorted > 6 && <span>{t('settings.import.unsortedMore', { n: result.unsorted - 6 })}</span>}
            </div>
          )}
          {result.skipped > 0 && result.skippedItems?.length > 0 && (
            // "무엇을 안 가져왔는지"가 오조작 감지의 핵심 — 숫자만 보여주면 이유는 리포트를 열어야
            // 안다(재검수 관찰 반영). 미분류와 같은 규격으로 상위 6건 + 이유를 그 자리에서 노출.
            <div style={{ fontSize: 11.5, color: 'var(--fg-2)', lineHeight: 1.6 }}>
              {t('settings.import.skippedList', { n: result.skipped })}
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {result.skippedItems.slice(0, 6).map((s) => (
                  <li key={s.rel} className="mono" style={{ fontSize: 10.5, overflowWrap: 'anywhere' }}>
                    {s.rel} — {t(`settings.import.reason.${s.reason}`)}
                  </li>
                ))}
              </ul>
              {result.skipped > 6 && <span>{t('settings.import.unsortedMore', { n: result.skipped - 6 })}</span>}
            </div>
          )}
          {result.reportRel && (
            <p style={{ fontSize: 11, color: 'var(--fg-3)', margin: 0 }}>
              {t('settings.import.report')}:{' '}
              <a href={`/api/companies/${ws}/files?rel=${encodeURIComponent(result.reportRel.replace(/^vault\//, ''))}&download=1`}
                onClick={artifactDownload(`/api/companies/${ws}/files?rel=${encodeURIComponent(result.reportRel.replace(/^vault\//, ''))}`, result.reportRel.split('/').pop())}
                target="_blank" rel="noopener noreferrer" className="mono"
                style={{ fontSize: 10.5, overflowWrap: 'anywhere', color: 'var(--fg-2)' }}>
                {result.reportRel}
              </a>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
