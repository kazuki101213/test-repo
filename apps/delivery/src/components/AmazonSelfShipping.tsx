import { useEffect, useState } from 'react';
import { getSupabase, inventorySerial, salesChannelLabel, type DeliveryTask } from '@bussan/shared';

type ShippingOrder = {
  orderId: string; amazonSku: string; shipBy: string | null; account: 'amazon-1' | 'amazon-2';
  // 2026-12-28：すでにAmazonへ発送の連絡が済んでいる注文（セラーセントラルで先に連絡したときなど）
  alreadyShipped?: boolean; carrier?: string | null; trackingLast4?: string | null; shipTime?: string | null; late?: boolean;
};
const sellerCentral = 'https://sellercentral.amazon.co.jp/orders-v3';
const carriers = [
  { value: 'yamato', label: 'ヤマト運輸' },
  { value: 'japanpost', label: '日本郵便' },
  { value: 'sagawa', label: '佐川急便' },
];
const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Tokyo' });

export default function AmazonSelfShipping({ task, onClose }: { task: DeliveryTask; onClose: () => void }) {
  const [order, setOrder] = useState<ShippingOrder | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sent, setSent] = useState<{ carrier?: string; trackingNumber?: string; shippedRecorded: boolean } | null>(null);

  async function confirmShipment() {
    const digits = tracking.normalize('NFKC').replace(/[\s-]/g, '');
    if (!carrier) { setSendError('配送業者を選んでください。'); return; }
    if (!/^[0-9]{10,14}$/.test(digits)) { setSendError('追跡番号は数字10〜14桁で入れてください。'); return; }
    const label = carriers.find(option => option.value === carrier)?.label ?? '';
    if (sending || !window.confirm(`${label}・追跡番号 ${digits} で、Amazonに発送したことを連絡します。購入者にも通知が届きます。よろしいですか？`)) return;
    setSending(true); setSendError('');
    try {
      const { data, error } = await getSupabase().functions.invoke<{ confirmed: boolean; carrier?: string; trackingNumber?: string; shippedRecorded?: boolean }>('amazon-self-shipping', {
        body: { itemId: task.id, action: 'confirm', carrier, trackingNumber: digits },
      });
      if (error) {
        const response = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
        throw new Error(response?.error || 'Amazonへの連絡に失敗しました。');
      }
      if (!data?.confirmed) throw new Error('Amazonへの連絡を確認できませんでした。');
      setSent({ carrier: data.carrier ?? label, trackingNumber: data.trackingNumber ?? digits, shippedRecorded: data.shippedRecorded === true });
    } catch (cause) {
      setSendError(cause instanceof Error ? cause.message : 'Amazonへの連絡に失敗しました。');
    } finally {
      setSending(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function lookup() {
      try {
        const { data, error } = await getSupabase().functions.invoke<ShippingOrder>('amazon-self-shipping', {
          body: { itemId: task.id }, signal: controller.signal,
        });
        if (error) {
          const response = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
          throw new Error(response?.error || 'Amazonの注文情報を取得できませんでした。');
        }
        if (!data || !/^\d{3}-\d{7}-\d{7}$/.test(data.orderId) ||
            data.account !== (task.sales_channel === '自己発送2' ? 'amazon-2' : 'amazon-1')) {
          throw new Error('対象のAmazon注文を確認できませんでした。');
        }
        if (!controller.signal.aborted) setOrder(data);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Amazonの注文を確認できませんでした。');
      }
    }
    void lookup();
    return () => controller.abort();
  }, [task.id, task.sales_channel, attempt]);

  return <section className="task-detail-inline amazon-self-shipping" aria-label="Amazon自己発送">
    <div className="amazon-self-shipping-summary">
      <h3>Amazon自己発送</h3>
      <p className="amazon-self-shipping-product"><strong>{inventorySerial(task)} {task.model_no || task.title}</strong>
        <span>{salesChannelLabel(task.sales_channel)}</span></p>
    </div>
    <div className="amazon-self-shipping-details">
      {order?.alreadyShipped ? <dl className="amazon-self-shipping-order">
        <dt>注文状況</dt><dd>Amazonへの発送連絡は済んでいます</dd>
        <dt>注文番号</dt><dd>{order.orderId}</dd>
        <dt>配送業者</dt><dd>{order.carrier || '—'}</dd>
        <dt>追跡番号</dt><dd>{order.trackingLast4 ? '末尾 ' + order.trackingLast4 : '—'}</dd>
        <dt>出荷日</dt><dd>{order.shipTime ? dateFormat.format(new Date(order.shipTime)) : '—'}</dd>
        <dt>出荷期限</dt><dd>{order.shipBy ? dateFormat.format(new Date(order.shipBy)) : '—'}</dd>
      </dl> : order ? <dl className="amazon-self-shipping-order">
        <dt>注文状況</dt><dd>未出荷</dd>
        <dt>注文番号</dt><dd>{order.orderId}</dd>
        <dt>AmazonのSKU</dt><dd>{order.amazonSku}</dd>
        <dt>出荷期限</dt><dd>{order.shipBy ? dateFormat.format(new Date(order.shipBy)) : '—'}</dd>
      </dl> : error ? <p className="error" role="alert">{error}</p> : <p role="status">Amazonの未出荷注文を確認しています…</p>}
    </div>
    {order?.alreadyShipped && <div className="amazon-self-shipping-done" role="status">
      <p>アプリでの操作はいりません。このやることは、出荷日のあとの取り込みで自動で消えます。</p>
      {order.late && <p className="error">出荷日が出荷期限より後で登録されています。管理者に連絡してください。</p>}
    </div>}
    {order && !order.alreadyShipped && (sent
      ? <p className="amazon-self-shipping-done" role="status">Amazonに発送を連絡しました（{sent.carrier}・{sent.trackingNumber}）。
        {sent.shippedRecorded ? 'このやることは消えます。' : 'アプリへの反映がまだのため、このやることは夜1時の取り込みのあとで消えます。'}</p>
      : <div className="amazon-self-shipping-confirm">
        <h4>発送したら</h4>
        <label>配送業者<select value={carrier} onChange={event => setCarrier(event.target.value)} disabled={sending}>
          <option value="">選んでください</option>
          {carriers.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>
        <label>追跡番号<input type="text" inputMode="numeric" autoComplete="off" placeholder="例：1234-5678-9012" value={tracking}
          onChange={event => setTracking(event.target.value)} disabled={sending}/></label>
        <button type="button" className="btn primary" onClick={() => void confirmShipment()} disabled={sending}>
          {sending ? 'Amazonに連絡しています…' : '発送しました（Amazonに連絡）'}</button>
        {sendError && <p className="error" role="alert">{sendError}</p>}
      </div>)}
    <div className="amazon-self-shipping-actions">
      {error && <button type="button" className="btn" onClick={() => { setError(''); setAttempt(current => current + 1); }}>再試行</button>}
      {order ? <a className="btn primary" href={sellerCentral + '/order/' + order.orderId} target="_blank" rel="noopener noreferrer">配送先住所を確認</a>
        : error && <a className="btn" href={sellerCentral + '/mfn/unshipped'} target="_blank" rel="noopener noreferrer">セラーセントラルの未出荷一覧</a>}
    </div>
  </section>;
}
