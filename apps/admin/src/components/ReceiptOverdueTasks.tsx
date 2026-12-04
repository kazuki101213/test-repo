import { useEffect, useState } from 'react';
import { getSupabase } from '@bussan/shared';
import { errorMessage } from '../errorMessage';
import { receiptTransactionUrl } from '../receiptEvaluation';
import './receiptEvaluationTasks.css';

// 2026-12-04 ユーザー指示：受取評価の遅れの報告（毎朝9時・Gemini）を、通知だけでなく「やること」で確認できるようにする。
// 最新の報告の「遅れ」「注意」のうち、今もまだ評価の記録がないものだけを出す（評価されると次の読み込みで消える）。
export type ReceiptOverdueItem = {
  report_date: string; level: '遅れ' | '注意'; reason: string; site: string; item_id: string; lots: string; days: number; url: string | null;
};

// 受取評価をする取引画面を開く（報告のサイト名「Yahoo!フリマ」はアプリの「ヤフフリ」）。
const transactionUrl = (row: ReceiptOverdueItem) => receiptTransactionUrl(row.site === 'Yahoo!フリマ' ? 'ヤフフリ' : row.site, row.item_id, row.url);

export default function ReceiptOverdueTasks() {
  const [rows, setRows] = useState<ReceiptOverdueItem[]>([]), [error, setError] = useState('');
  useEffect(() => {
    let active = true, inFlight = false;
    async function refresh() {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const { data, error } = await getSupabase().rpc('receipt_overdue_report_items');
        if (error) throw error;
        if (active) { setRows(Array.isArray(data) ? data as ReceiptOverdueItem[] : []); setError(''); }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally { inFlight = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 300000);
    window.addEventListener('focus', refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);
  return <>{error && <li className="error" role="alert">{error}</li>}{rows.map(row => {
    const url = transactionUrl(row), date = row.report_date.slice(5).replace('-', '/');
    return <li key={row.site + ':' + row.item_id} className="admin-task-card admin-simple-task receipt-evaluation-task receipt-overdue-task">
      <div className="task-action-details">
        <strong>{row.level === '遅れ' ? '受取評価の遅れ' : '受取評価の注意'}</strong>
        {url ? <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`${row.site}の取引画面を開く`}>【{row.lots}】</a> : <span>【{row.lots}】</span>}
        <span>{row.site}・購入から{row.days}日</span>
        <small>{row.reason}（{date}の報告）</small>
      </div>
    </li>;
  })}</>;
}
