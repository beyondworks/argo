'use client';

import { useState } from 'react';
import { useLang } from '@/lib/i18n';
import { BASE } from '@/lib/downloads'; // 링크 단일 출처

// 히어로와 1장 사이의 설치 인터루드 — 챕터 인트로와 동일한 시각 문법(rule-top → 키커/카운터 →
// 초대형 타이틀 → 세리프 부제 → 태그라인)을 따르고, 챕터의 아트 자리에 터미널 창을 놓는다.
// OS별 명령은 전부 실동작 검증 경로만: linux=install.sh(정본), mac=최신 dmg 직다운+열기,
// win=고정 파일명 설치본 직다운+실행 (argo-agent Latest 자산 — 파일명 고정이라 URL 안정).
// 맥·윈도우는 「앱 / CLI만」을 고른다(기본 앱 — 예전 동작 그대로). cli = 앱 없이 argo 명령만 설치하는 공식 스크립트
// (맥 install.sh의 Darwin 갈래, 윈도우 install.ps1 — README "Terminal-only argo"). 리눅스는 원래 CLI라 선택이 없다.
const OSES = [
  {
    id: 'mac',
    tab: 'MACOS',
    shell: 'argo — zsh',
    prompt: '$',
    // 칩을 uname으로 갈라 받는다 — 인텔 재지원(v0.1.27) 이후로 실리콘 dmg를 인텔 맥에 주면 실행이 안 된다.
    // 탭을 늘리는 대신 한 줄 안에서 해결(이 섹션의 약속이 "설치도 한 줄"이다).
    cmd: `curl -fsSL -o /tmp/argo.dmg ${BASE}/argo-macos-$([ "$(uname -m)" = arm64 ] && echo apple-silicon || echo intel).dmg && open /tmp/argo.dmg`,
    cli: `curl -fsSL ${BASE}/install.sh | bash`,
  },
  {
    id: 'win',
    tab: 'WINDOWS',
    shell: 'argo — powershell',
    prompt: '>',
    cmd: `iwr -useb ${BASE}/argo-windows-setup.exe -OutFile "$env:TEMP\\argo-setup.exe"; & "$env:TEMP\\argo-setup.exe"`,
    cli: `irm ${BASE}/install.ps1 | iex`,
  },
  {
    id: 'linux',
    tab: 'LINUX',
    shell: 'argo — bash',
    prompt: '$',
    cmd: `curl -fsSL ${BASE}/install.sh | bash`,
  },
];

export default function InstallSection() {
  const { t } = useLang();
  const [osId, setOsId] = useState('mac');
  const [mode, setMode] = useState('app'); // 'app' | 'cli' — 맥·윈도우만 쓴다
  const [copied, setCopied] = useState(false);
  const os = OSES.find((o) => o.id === osId);
  const cli = Boolean(os.cli) && mode === 'cli';
  const cmd = cli ? os.cli : os.cmd;
  const noteKey = `install.note.${os.id}${cli ? '.cli' : ''}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* 클립보드 미허용 — 드래그 복사 가능하므로 조용히 무시 */ }
  }

  return (
    <section className="install-section" id="install">
      <div className="rule-top" />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span className="mono-label">{t('install.kicker')}</span>
        <span className="mono-label mono-dim">MAC · WIN · LINUX</span>
      </div>
      <h2 className="chapter-title">{t('install.title')}</h2>
      <p className="chapter-sub">{t('install.sub')}</p>

      <div className="install-row">
        <p className="chapter-tagline">{t(noteKey)}</p>

        {/* 터미널 창 — 챕터의 아트 자리(우측). 모노크롬 트래픽 닷 + OS 탭 + 블링킹 커서 */}
        <div className="install-term">
          <div className="term-bar">
            <span className="term-dot" aria-hidden />
            <span className="term-dot" aria-hidden />
            <span className="term-dot" aria-hidden />
            <span className="term-tabs" role="tablist" aria-label="OS">
              {OSES.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="tab"
                  aria-selected={o.id === osId}
                  className={`term-tab${o.id === osId ? ' on' : ''}`}
                  onClick={() => { setOsId(o.id); setCopied(false); }}
                >
                  {o.tab}
                </button>
              ))}
            </span>
            <button className="install-copy" onClick={copy} type="button" aria-label={t('install.copy')}>
              {copied ? t('install.copied') : t('install.copy')}
            </button>
          </div>
          <div className="term-body">
            <div className="term-head">
              <span className="term-shell mono-label mono-dim">{os.shell}</span>
              {os.cli && (
                <span className="term-modes" role="group" aria-label={t('install.mode.label')}>
                  {['app', 'cli'].map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={mode === m}
                      className={`term-mode${mode === m ? ' on' : ''}`}
                      onClick={() => { setMode(m); setCopied(false); }}
                    >
                      {t(`install.mode.${m}`)}
                    </button>
                  ))}
                </span>
              )}
            </div>
            <div className="term-cmdrow">
              <span className="install-prompt" aria-hidden>{os.prompt}</span>
              <code className="install-cmd">{cmd}</code>
              <span className="term-caret" aria-hidden />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
