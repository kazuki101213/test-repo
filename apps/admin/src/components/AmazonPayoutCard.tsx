import { yen } from '@bussan/shared';
import { isPlainObject, readDeviceCache, writeDeviceCache } from '@bussan/shared';
import { useEffect, useState } from 'react';
import { fetchAmazonPayoutSummary, fetchCardPaymentInfo, type AmazonPayout, type AmazonPayoutSummary, type CardPaymentInfo } from '../api';
import PayoutDuePanel, { ownerLabel, type CardBill, type OwnerTransfer } from './PayoutDuePanel';

const ACCOUNTS = ['Amazon1', 'Amazon2'] as const;
const FEE_LABELS: Record<string, string> = {
  ShippingService: '配送料', Refund: '返金', ServiceFee: 'Amazonの料金', DebtRecovery: 'カード等での精算',
  Adjustment: '調整', Retrocharge: '調整',
};
const FEE_DESCRIPTIONS: Record<string, string> = {
  Subscription: '月額利用料', FBAPostInboundTransportation: 'FBA納品送料', DebtPayment: 'カード等での精算',
  // 2026-12-28：返送手数料・保管手数料が「Amazonの料金」とだけ出ていた。中身の名前で出す。
  FBARemoval: 'FBA在庫の返送手数料', FBAStorageBilling: 'FBA在庫保管手数料',
};

// 2026-12-23 ユーザー指示：名前は名字だけでなく「AA 長部 一輝」の形で出す。
const nameOf = (owners: AmazonPayoutSummary['owners'], code: string | null, name: string | null) => {
  const owner = owners.find(o => o.code === code);
  return owner ? ownerLabel(owner) : name ?? '—';
};
const day = (value: string | null) => value ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }).format(new Date(value)) : '';
// プルダウンは横に並べるので短く（今年は月/日だけ）。
const shortDay = (value: string | null) => {
  if (!value) return '';
  const date = new Date(value), thisYear = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric' });
  const sameYear = thisYear.format(date) === thisYear.format(new Date());
  return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', ...(sameYear ? {} : { year: 'numeric' }), month: 'numeric', day: 'numeric' }).format(date);
};
const clock = (value: string | null) => value ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '';
// 日付は振込日ではなく申請日（＝Amazonの支払いグループが締まった日時）で出す（2026-11-24 ユーザー指定）。
const requestedAt = (payout: AmazonPayout) => payout.group_end ?? payout.fund_transfer_date;
const signed = (value: number) => value < 0 ? `−${Math.abs(value).toLocaleString('ja-JP')}` : value.toLocaleString('ja-JP');

function PayoutBlock({ payout, owners, open }: { payout: AmazonPayout; owners: AmazonPayoutSummary['owners']; open: boolean }) {
  const matches = payout.total !== null && payout.total === payout.line_total;
  const date = day(requestedAt(payout));
  const amount = (code: string) => payout.lines.filter(line => line.owner_code === code).reduce((sum, line) => sum + (line.amount ?? 0), 0);
  const items = (code: string) => new Set(payout.lines
    .filter(line => line.owner_code === code && line.type === 'Shipment' && line.serial).map(line => line.serial)).size;
  return <section className="payout-request" aria-label={`${payout.account} ${date} の振込`}>
    <div className="payout-head">
      {/* 残高がマイナスで、登録カードから引き落とされた回は「カード請求」と出す（2026-11-24 ユーザー指示）。販売先名は上のプルダウンにあるので出さない（2026-11-29 ユーザー指定）。 */}
      <span>{date && `${date}　`}{(payout.total ?? 0) < 0 ? `カード請求 ${yen(Math.abs(payout.total ?? 0))}` : `振込 ${yen(payout.total)}`}
        {/* 銀行への振込に失敗した回は、Amazonが次の振込に足し戻す（2026-11-29）。 */}
        {payout.fund_transfer_status === 'Failed' && <span className="payout-failed">（振込失敗・次の振込で受け取り）</span>}</span>
      <span className={matches ? 'payout-match' : 'payout-mismatch'}>{matches ? '✓ 内訳と一致' : `内訳の合計 ${yen(payout.line_total)}`}</span>
    </div>
    <div className="dashboard-comparison">
      {owners.map(owner => <div className="dashboard-comparison-panel" key={owner.code}>
        <h4>{ownerLabel(owner)}</h4>
        <div className="kpi-value">{amount(owner.code) < 0 ? <><span className="payout-card-charge">カード請求</span> {yen(Math.abs(amount(owner.code)))}</> : yen(amount(owner.code))} <span className="dashboard-kpi-count">{items(owner.code)} 点</span></div>
      </div>)}
    </div>
    <details className="payout-lines" open={open}>
      <summary>内訳</summary>
      <div className="scroll payout-table" tabIndex={0} role="region" aria-label={`${payout.account} ${date} の振込の内訳`}><table>
        <thead><tr><th scope="col">通番号</th><th scope="col">型番</th><th scope="col">担当者</th><th scope="col">販売先</th><th scope="col" className="num">振込額</th></tr></thead>
        <tbody>
          {payout.lines.map((line, index) => {
            const note = line.type === 'Shipment' ? null
              : FEE_DESCRIPTIONS[line.description ?? ''] ?? FEE_LABELS[line.type ?? ''] ?? line.description ?? line.type;
            // 通番号と型番は別の列に分ける（2026-11-29 ユーザー指定）。
            const resent = line.resent_from ? `${shortDay(line.resent_from)}の振込失敗分` : null;
            const notes = [note, resent].filter(Boolean).join('・');
            const value = line.amount ?? 0;
            return <tr key={`${line.sku ?? ''}-${index}`}>
              <td>{line.serial || '—'}</td>
              {/* 配送料は型番の代わりに「配送料」と出す（2026-11-29 ユーザー指定）。 */}
              <td>{line.type === 'ShippingService' ? <>{note}{resent ? `（${resent}）` : ''}</> : <>{line.product || notes || '—'}{line.product && notes ? `（${notes}）` : ''}</>}</td>
              <td>{line.owner_name ? nameOf(owners, line.owner_code, line.owner_name) : '—'}</td>
              <td>{payout.account}</td>
              <td className={`num${value < 0 ? ' payout-negative' : ''}`}>{signed(value)}</td>
            </tr>;
          })}
        </tbody>
      </table></div>
    </details>
  </section>;
}

// 2026-12-23 カードの請求額（メールから取り込み）と石嶋さんからの振込は read_card_payment_info で読む。手元の見本では props で渡す。
export default function AmazonPayoutCard({ cacheUser, transfers, bills }: { cacheUser?: string; transfers?: OwnerTransfer[]; bills?: CardBill[] }) {
  // 2026-12-02：前回の振込の表示をすぐ見せ、裏で最新に読み直す。
  const [summary, setSummary] = useState<AmazonPayoutSummary | null>(() => readDeviceCache<AmazonPayoutSummary>(cacheUser, 'amazon-payout', (v): v is AmazonPayoutSummary =>
    isPlainObject(v) && Array.isArray(v.payouts) && Array.isArray(v.owners)));
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<string>('');
  const [groupId, setGroupId] = useState<string>('');

  useEffect(() => {
    let active = true;
    fetchAmazonPayoutSummary()
      .then(data => { if (active) { setSummary(data); writeDeviceCache(cacheUser, 'amazon-payout', data); } })
      .catch((e: unknown) => { if (active) setError((e instanceof Error ? e.message : 'Amazonの振込を読み込めませんでした。') + (summary ? '（表示は前回の内容です）' : '')); });
    return () => { active = false; };
  }, [cacheUser]);

  const [cardInfo, setCardInfo] = useState<CardPaymentInfo | null>(null);
  useEffect(() => {
    if (transfers || bills) return;
    let active = true;
    // 読めなくても振込の表示は出す（請求額の欄が空になるだけ）
    fetchCardPaymentInfo().then(data => { if (active) setCardInfo(data); }).catch(() => { if (active) setCardInfo({ bills: [], transfers: [] }); });
    return () => { active = false; };
  }, [cacheUser, transfers, bills]);

  const payouts = summary?.payouts ?? [];
  // 最初は一番新しい振込のアカウントを選ぶ（振込は新しい順に届く）。
  const selectedAccount = account || payouts[0]?.account || 'Amazon2';
  const accountPayouts = payouts.filter(payout => payout.account === selectedAccount);
  const selected = accountPayouts.find(payout => payout.group_id === groupId) ?? accountPayouts[0];
  // 金額は出さない（2026-11-24 ユーザー指示）。同じ日に2回あるときだけ時刻で見分ける。
  const sameDay = (payout: AmazonPayout) => accountPayouts.filter(other =>
    shortDay(requestedAt(other)) === shortDay(requestedAt(payout))).length > 1;

  return <div className="card payout-summary-card">
    <h3>Amazonペイメント</h3>
    {error && <p className="error" role="alert">{error}</p>}
    {!error && !summary && <p className="muted">読み込み中…</p>}
    {summary && <>
      {/* 受け取り済みの額を読む前に出すと、一瞬多い額が出るので待つ */}
      {(transfers || bills || cardInfo) && <PayoutDuePanel summary={summary} transfers={transfers ?? cardInfo?.transfers ?? []} bills={bills ?? cardInfo?.bills ?? []} />}
      <div className="payout-selects">
        <label>販売先 <select value={selectedAccount} onChange={event => { setAccount(event.target.value); setGroupId(''); }}>
          {ACCOUNTS.map(name => <option key={name} value={name}>{name}</option>)}
        </select></label>
        <label>申請日 <select value={selected?.group_id ?? ''} disabled={!accountPayouts.length} onChange={event => setGroupId(event.target.value)}>
          {!accountPayouts.length && <option value="">—</option>}
          {accountPayouts.map(payout => <option key={payout.group_id} value={payout.group_id}>
            {shortDay(requestedAt(payout))}{sameDay(payout) ? ` ${clock(requestedAt(payout))}` : ''}
          </option>)}
        </select></label>
      </div>
      {selected
        ? <PayoutBlock key={`${selected.account}-${selected.group_id}`} payout={selected} owners={summary.owners} open />
        : <p className="payout-na">{selectedAccount}：振込の明細を取得できていません{selectedAccount === 'Amazon1' ? '（権限の設定待ち）' : ''}</p>}
    </>}
  </div>;
}
