'use client';
// 결재 대기 — 왼쪽 패널 「결재 대기」 줄이 여는 화면(유건 2026-12-09 「'결재 대기'는 눌러도 안들어가지는데 확인 해주고」).
// 데크 오른쪽의 결재 대기(ApprovalQueue)를 그대로 쓴다 — 승인·거절·관리자 전용 판정이 한 곳에 있다.
import { use, useEffect, useState } from 'react';
import { api } from '../../../ui';
import { useLang } from '../../../i18n';
import { ApprovalQueue } from '../deck-side';

export default function ApprovalsPage({ params }) {
  const { ws } = use(params);
  const { t } = useLang();
  const [agents, setAgents] = useState([]);
  useEffect(() => { api(`/api/companies/${ws}`).then((d) => setAgents(d?.agents ?? [])).catch(() => {}); }, [ws]);
  return (
    <div className="ws-page approvals-page">
      <div className="ws-title-row"><div><h1 className="ws-h1">{t('home.pendingTitle')}</h1><p className="ws-sub">{t('approvals.sub')}</p></div></div>
      <div className="ws-panel"><ApprovalQueue ws={ws} agents={agents} /></div>
    </div>
  );
}
