import { useEffect, useState } from 'react';
import type { ReactNode, RefObject } from 'react';

import type { Staff, InvoiceReceipt } from '@bussan/shared';
import { staffDisplayName, deliveryStaffOptions, invoiceReceiptDetails, downloadInvoicePdf } from '@bussan/shared';
import DateInput from '../components/DateInput';
import MonthInput from '../components/MonthInput';
import { findInvoice, invoiceProfiles, prepareInvoice, submitDocuments, saveInvoiceProfile, japanToday, monthlyGrossProfit, recentInvoiceMonths, bidInvoiceDays, startingBidDays } from '../invoices';
import PackedSummary from '../components/PackedSummary';
import GrossProfitSummary from '../components/GrossProfitSummary';
import InvoiceSheet from '../components/InvoiceSheet';
import InvoiceReceipts from '../components/InvoiceReceipts';
import InvoiceExtraRows from '../components/InvoiceExtraRows';
import ReceiptSheets from '../components/ReceiptSheets';
import InvoiceAttachmentPreview from '../components/InvoiceAttachmentPreview';
import DocumentPreview from '../components/DocumentPreview';
import type { BidInvoiceDays, Invoice, InvoiceDetails, InvoiceLine, InvoiceProfile, InvoiceSnapshot } from '../invoices';
import '../invoice.css';
import NumberInput from '../components/NumberInput';
import BidReportCheck from '../components/BidReportCheck';

const previewPage = (page: ReactNode, index: number) => <DocumentPreview key={index}>{page}</DocumentPreview>;
const errorText = (e: unknown) => e instanceof Error ? e.message : (e as { message?: string })?.message ?? '読み込みに失敗しました。';
const defaultAuctionDays = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return [] as string[];
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length: days }, (_, index) => index + 1)
    .filter(day => [1, 3, 5].includes(new Date(Date.UTC(year, monthNumber - 1, day)).getUTCDay()))
    .map(day => `${month}-${String(day).padStart(2, '0')}`)
    // まだ来ていない日は作業していないので入れない（月の途中で申請しても、押すだけで済むように）。
    .filter(date => date <= japanToday());
};
// 入札作業の変更カレンダー（ユーザーと石川さんの取り決め）：2026-11-21までは従来の方法（11/8〜21はCodex方式と併用）で4,500円、2026-11-22からはCodex方式のみで2,500円。
// 2026-12-17 ユーザー指示：ヤフオク入札作業（月水金）を株式会社吉光にも任せる。単価は1日2,000円。粗利益連動調整は石川さんだけ。
// 2026-12-30 ユーザー指示：吉光さんの初期値は、前の月に送った「作業日」（予定）。請求書で実際に作業した日を選び直すと「作業日」にも入る。始めた日は2026-12-21。
const ISHIKAWA = '石川秀樹';
const YOSHIMITSU = '株式会社吉光';
const YOSHIMITSU_AUCTION_START = '2026-12-21';
const hasAuctionWork = (issuer?: string) => issuer === ISHIKAWA || issuer === YOSHIMITSU;
const auctionWorkdayLine = (date: string, issuer?: string): InvoiceLine => ({ date, description: 'ヤフオク入札作業日', quantity: 1,
  unit_price: issuer === YOSHIMITSU ? 2000 : date < '2026-11-22' ? 4500 : 2500 });
const defaultAuctionLines = (month: string, issuer?: string) => !hasAuctionWork(issuer) ? [] : defaultAuctionDays(month)
  .filter(date => issuer !== YOSHIMITSU || date >= YOSHIMITSU_AUCTION_START)
  .map(date => auctionWorkdayLine(date, issuer));
const workdaysPerRow = 8;
// 2026-12-17 ユーザー指示：入札作業日は日付の羅列ではなく、週ごとに「月・水・金」の3列のチェックボックスで選ぶ。
const auctionWeekdays = [{ dow: 1, label: '月' }, { dow: 3, label: '水' }, { dow: 5, label: '金' }];
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const auctionWeeks = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return [] as { monday: string; days: (string | null)[] }[];
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const weeks = new Map<string, (string | null)[]>();
  for (let day = 1; day <= last; day++) {
    const d = new Date(Date.UTC(year, monthNumber - 1, day));
    const slot = auctionWeekdays.findIndex(w => w.dow === d.getUTCDay());
    if (slot < 0) continue;
    const monday = isoDate(new Date(Date.UTC(year, monthNumber - 1, day - (d.getUTCDay() - 1))));
    const row = weeks.get(monday) ?? [null, null, null];
    row[slot] = isoDate(d);
    weeks.set(monday, row);
  }
  return [...weeks.entries()].map(([monday, days]) => ({ monday, days }));
};
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

function ProfileEditor({ profile, onSave }: { profile: InvoiceProfile; onSave: (p: InvoiceProfile) => void }) {
  const [draft, setDraft] = useState(profile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fields: [keyof InvoiceDetails, string][] = [
    ['issuer_name', '請求者名'], ['postal', '郵便番号'], ['address', '住所'], ['phone', '電話番号'], ['email', 'メールアドレス'],
    ['bank', '銀行名'], ['bank_code', '銀行コード'], ['branch', '支店名'], ['branch_code', '支店番号'],
    ['account_type', '口座種別'], ['account_number', '口座番号'], ['holder', '口座名義'], ['holder_kana', '口座名義カナ'], ['recipient', '請求先'],
  ];
  return <form className="card invoice-settings no-print" onSubmit={e => {
    e.preventDefault(); setBusy(true); setError('');
    void saveInvoiceProfile(draft).then(() => onSave(draft)).catch(e => setError(errorText(e))).finally(() => setBusy(false));
  }}>
    <h2>設定変更</h2>
    <div className="invoice-fields">
      <label>単価(円)<NumberInput comma min="0" max="1000000" step="1" required value={draft.unit_price} onChange={e => setDraft({ ...draft, unit_price: e.target.valueAsNumber })} /></label>
      {fields.filter(([key]) => key !== 'recipient').map(([key, label]) => <label key={key}>{label}{key === 'address'
        ? <textarea rows={2} maxLength={1000} value={draft.details[key]} onChange={e => setDraft({ ...draft, details: { ...draft.details, [key]: e.target.value } })} />
        : <input type="text" maxLength={1000} required={['issuer_name', 'bank', 'branch', 'account_number', 'holder'].includes(key)} value={draft.details[key]} onChange={e => setDraft({ ...draft, details: { ...draft.details, [key]: e.target.value } })} />}</label>)}
      <div className="invoice-recipient-save"><label>請求先<textarea rows={3} maxLength={1000} required value={draft.details.recipient} onChange={e => setDraft({ ...draft, details: { ...draft.details, recipient: e.target.value } })} /></label><button className="btn" disabled={busy}>保存</button></div>
    </div>
    {error && <div className="error" role="alert">{error}</div>}
  </form>;
}

export interface InvoiceReviewState {
  invoice: Invoice | null; receiptVersion: number | null; busy: boolean; dirty: boolean; ready: boolean; pdfReady?: boolean;
}
export interface InvoiceReviewContext {
  staffId: string; month: string; receiptVersion: number | null;
  onStateChange: (state: InvoiceReviewState) => void; onSaved?: () => void; pdfButtonRef?: RefObject<HTMLButtonElement>; toolbarActions?: ReactNode;
  // 2026-12-06 ユーザー指示：確認画面では、作成日・保存・承認・閉じるの列の下に出す（領収書の自動照合など）。
  afterToolbar?: ReactNode;
  // 2026-12-06 ユーザー指示：確認画面では、備考欄のすぐ下に出す（領収書の自動照合）。
  afterNote?: ReactNode;
}
export default function Invoices({ staff, onNavigationChange, review, initialMonth }: { staff: Staff; onNavigationChange: (state: 'busy' | 'dirty' | null) => void; review?: InvoiceReviewContext; initialMonth?: string }) {
  const [profiles, setProfiles] = useState<InvoiceProfile[]>([]);
  const [staffId, setStaffId] = useState(review?.staffId ?? staff.id);
  const [month, setMonth] = useState(review?.month ?? initialMonth ?? japanToday().slice(0, 7));
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [snapshot, setSnapshot] = useState<InvoiceSnapshot | null>(null);
  const [extras, setExtras] = useState<InvoiceLine[]>([]);
  const [workdays, setWorkdays] = useState<InvoiceLine[]>([]);
  const [bidDays, setBidDays] = useState<BidInvoiceDays | null>(null);
  const [newWorkday, setNewWorkday] = useState('');
  const [grossProfit, setGrossProfit] = useState<number | null>(null);
  const [grossProfitLoading, setGrossProfitLoading] = useState(false);
  const [issued, setIssued] = useState(japanToday());
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(true);
  const [settings, setSettings] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [reload, setReload] = useState(0);
  const [receiptBusy, setReceiptBusy] = useState(true);
  const [receiptSaving, setReceiptSaving] = useState(false);
  const [receiptVersion, setReceiptVersion] = useState<number | null>(review?.receiptVersion ?? null);
  const [receiptTableTarget, setReceiptTableTarget] = useState<HTMLDivElement | null>(null);
  const [receiptRows, setReceiptRows] = useState<InvoiceReceipt[]>([]);
  const [pdfBusy, setPdfBusy] = useState(false);
  useEffect(() => {
    review?.onStateChange({invoice,receiptVersion,busy:busy || receiptSaving || pdfBusy,dirty,
      pdfReady:!!snapshot && !loading && !profileLoading && !receiptBusy && !settings,
      ready:!!invoice && !!snapshot && !loading && !profileLoading && !receiptBusy && !error && !settings});
  }, [invoice,receiptVersion,busy,receiptSaving,pdfBusy,dirty,snapshot,loading,profileLoading,receiptBusy,error,settings,review?.onStateChange]);
  const reviewPage = (label: string) => (page: ReactNode, index: number) => <section className="invoice-review-page" aria-label={`${label} ${index + 1}ページ`} key={`${label}-${index}`}><h3>{label}</h3><DocumentPreview>{page}</DocumentPreview></section>;
  const profile = profiles.find(p => p.staff_id === staffId);
  const isIshikawa = profile?.details.issuer_name === ISHIKAWA;
  const showAuctionWork = hasAuctionWork(profile?.details.issuer_name);
  const canSeeGrossProfit = staff.role !== 'deliverer';
  const historyMonths = recentInvoiceMonths();

  useEffect(() => {
    onNavigationChange(busy || receiptBusy || pdfBusy ? 'busy' : dirty || settings ? 'dirty' : null);
    return () => onNavigationChange(null);
  }, [busy, receiptBusy, pdfBusy, dirty, settings, onNavigationChange]);

  useEffect(() => {
    let cancelled = false;
    setProfileLoading(true);
    void invoiceProfiles().then(allRows => {
      if (cancelled) return;
      const rows = staff.role === 'admin'
        ? deliveryStaffOptions(allRows.map(row => ({ ...row, name: row.details.issuer_name,
          // 3アプリ化 第4段階：全員の担当者の情報が読めたときだけ表の並びを使う（一部だけ読めないときは今までの一覧で並べる）
          ...(allRows.every(r => r.staff) ? { code: row.staff!.code, roster_order: row.staff!.roster_order, is_active: row.staff!.is_active } : {}) }))) : allRows;
      setProfiles(rows);
      if (!review && !rows.some(p => p.staff_id === staff.id) && staff.role === 'admin' && rows[0]) setStaffId(rows[0].staff_id);
    }).catch(e => { if (!cancelled) setError(errorText(e)); }).finally(() => { if (!cancelled) setProfileLoading(false); });
    return () => { cancelled = true; };
  }, [staff.id, staff.role, reload, !!review]);

  useEffect(() => {
    let cancelled = false;
    setSnapshot(null); setInvoice(null); setReceiptRows([]); setExtras([]); setWorkdays([]); setBidDays(null); setNewWorkday(''); setNote(''); setDirty(false); setSettings(false); setMessage('');
    if (profileLoading) return;
    if (!profile || !month) { setLoading(false); return; }
    setLoading(true); setError('');
    void (async () => {
      const saved = await findInvoice(staffId, month);
      const preview = saved?.snapshot ?? await prepareInvoice(staffId, month);
      const issuer = profile.details.issuer_name;
      const bid = issuer === YOSHIMITSU ? await bidInvoiceDays(staffId, month) : null;
      if (cancelled) return;
      setBidDays(bid);
      const savedExtras = saved?.extras ?? [];
      const savedWorkdays = savedExtras.filter(line => line.description === 'ヤフオク入札作業日');
      setInvoice(saved); setSnapshot(preview);
      setExtras(savedExtras.filter(line => line.description !== 'ヤフオク入札作業日' && line.description !== '粗利益連動調整'));
      setWorkdays(hasAuctionWork(issuer) ? (saved ? savedWorkdays : bid ? startingBidDays(bid).map(date => auctionWorkdayLine(date, issuer)) : defaultAuctionLines(month, issuer)) : []);
      setNote(saved?.note ?? ''); setIssued(saved?.issued_on ?? japanToday());
    })().catch(e => { if (!cancelled) setError(errorText(e)); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [staffId, month, profileLoading, profile, reload]);

  useEffect(() => {
    if (!isIshikawa || !month) { setGrossProfit(null); return; }
    let cancelled = false;
    setGrossProfit(null);
    setGrossProfitLoading(true);
    void monthlyGrossProfit(staffId, month).then(value => { if (!cancelled) setGrossProfit(value.total); })
      .catch(e => { if (!cancelled) setError(errorText(e)); })
      .finally(() => { if (!cancelled) setGrossProfitLoading(false); });
    return () => { cancelled = true; };
  }, [staffId, month, isIshikawa, reload]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const leave = () => !dirty || window.confirm('保存していない変更を破棄しますか？');
  const addWorkday = () => {
    if (!newWorkday || !newWorkday.startsWith(`${month}-`) || calendarDates.has(newWorkday) || workdays.some(row => row.date === newWorkday)) return;
    setWorkdays(rows => [...rows, auctionWorkdayLine(newWorkday, profile?.details.issuer_name)].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))); setNewWorkday(''); setDirty(true); setMessage('');
  };
  const editableExtras: InvoiceLine[] = [...extras, ...workdays];
  const weeks = auctionWeeks(month);
  const calendarDates = new Set(weeks.flatMap(w => w.days.filter((d): d is string => !!d)));
  const otherWorkdays = workdays.filter(row => !row.date || !calendarDates.has(row.date));
  const workdayRows = Array.from({ length: Math.ceil(otherWorkdays.length / workdaysPerRow) }, (_, row) =>
    otherWorkdays.slice(row * workdaysPerRow, (row + 1) * workdaysPerRow));
  const toggleWorkday = (date: string, checked: boolean) => {
    setWorkdays(rows => checked
      ? (rows.some(row => row.date === date) ? rows : [...rows, auctionWorkdayLine(date, profile?.details.issuer_name)].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')))
      : rows.filter(row => row.date !== date));
    setDirty(true); setMessage('');
  };
  const setWorkdayPrice = (date: string | null, price: number) => {
    setWorkdays(rows => rows.map(row => row.date === date ? { ...row, unit_price: price } : row)); setDirty(true); setMessage('');
  };
  const auctionBasePay = workdays.reduce((sum, row) => sum + (Number.isFinite(row.unit_price) ? row.quantity * row.unit_price : 0), 0);
  const auctionProfitPay = isIshikawa ? Math.floor(Math.max(grossProfit ?? 0, 0) * 0.1) : 0;
  const auctionAdjustment = Math.max(0, auctionProfitPay - auctionBasePay);
  const previewExtras: InvoiceLine[] = [...editableExtras, ...(auctionAdjustment > 0 ? [{ date: null, description: '粗利益連動調整', quantity: 1, unit_price: auctionAdjustment }] : [])];
  const claimedReceipts = invoice?.approved_at
    ? (snapshot?.receipt_lines ?? []).map(row => ({ ...row, url: receiptRows.find(file => file.id === row.id)?.url ?? '' }))
    : invoiceReceiptDetails(receiptRows).sort((a, b) => (a.spent_on ?? '').localeCompare(b.spent_on ?? ''));
  async function printDocument() {
    if (pdfBusy || receiptBusy) return;
    setPdfBusy(true); setError('');
    try {
      // Let pending receipt layout finish before collecting the rendered pages.
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      const selector = '.invoice-document .invoice-sheet,.receipt-document .receipt-summary-sheet,.receipt-document .receipt-photo-sheet';
      const elements = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const files = claimedReceipts;
      if (files.some(file => !file.url)) throw new Error('請求書に含まれる添付を読み込めません。再読み込みしてください。');
      await downloadInvoicePdf(elements, files, `請求書_明細表_領収書_${month}.pdf`);
    } catch (e) { setError(errorText(e)); } finally { setPdfBusy(false); }
  }
  // 予定のまま請求しないように、担当者が送る前に、実際に作業した日かどうかを1回だけ確かめる。
  const confirmWorkdays = () => !bidDays || !!review || staff.role === 'admin' || !workdays.length
    || window.confirm(`入札作業日は${workdays.length}日（${workdays.map(row => shortDate(row.date ?? '')).join('、')}）です。実際に作業した日と合っていますか？`);
  async function save() {
    if (!confirmWorkdays()) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const saved = await submitDocuments(staffId, month, issued, editableExtras, note, invoice, true, receiptRows.some(row => row.document_type !== 'invoice'), result => setReceiptVersion(current => result.receipt_version ?? current));
      if (saved) {
        setInvoice(saved); setSnapshot(saved.snapshot);
        setExtras(saved.extras.filter(line => line.description !== 'ヤフオク入札作業日' && line.description !== '粗利益連動調整'));
        setWorkdays(saved.extras.filter(line => line.description === 'ヤフオク入札作業日'));
        setDirty(false); review?.onSaved?.();
      }
      setMessage(review ? '請求書を保存しました。' : '請求書を送信しました。');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  return <section className="invoices" data-print="invoice">
    <div className="card invoice-workspace">
    <div className="invoice-header no-print">

      <div className="invoice-toolbar-scroll"><div className="invoice-toolbar">
        {!review && <label className="invoice-staff-field">担当者<select value={staffId} disabled={staff.role !== 'admin' || busy || receiptBusy || pdfBusy || loading} onChange={e => { if (leave()) setStaffId(e.target.value); }}>{profiles.map(p => <option key={p.staff_id} value={p.staff_id}>{staffDisplayName(p.details.issuer_name)}</option>)}</select></label>}
        {!review && <label>請求月<MonthInput aria-label="請求対象月" required value={month} disabled={busy || receiptBusy || pdfBusy} onChange={e => { if (e.target.value && leave()) setMonth(e.target.value); }} /></label>}
        <label>作成日<DateInput form="invoice-submit-form" required value={issued} disabled={busy || receiptBusy || pdfBusy || loading || settings || !!invoice?.approved_at} onChange={e => { setIssued(e.target.value); setDirty(true); }} /></label>
        {!review && profile && <button type="button" className="btn invoice-settings-button" disabled={busy || receiptBusy || pdfBusy || loading} onClick={() => { if (leave()) setSettings(s => !s); }}>設定変更</button>}
        <div className="invoice-toolbar-actions">
        {snapshot && <button ref={review?.pdfButtonRef} type="button" className="btn invoice-pdf-button" disabled={busy || receiptBusy || pdfBusy || settings} onClick={() => void printDocument()}>{review ? 'PDF保存' : '請求書PDF保存'}</button>}
        {snapshot && !invoice?.approved_at && <button type="submit" form="invoice-submit-form" className="btn primary invoice-send-button" disabled={busy || receiptBusy || pdfBusy || loading || settings || (isIshikawa && grossProfitLoading) || (!snapshot.lines.length && !editableExtras.length && !claimedReceipts.length)}>{review ? '保存' : '請求書送信'}</button>}
        {review?.toolbarActions}
        </div>
      </div></div>
      {!loading && !profileLoading && !profile && <p>請求書の設定がありません。管理者に設定の登録を依頼してください。</p>}
      {pdfBusy && <p role="status">PDFを作成中…添付が多い場合は少し時間がかかります。</p>}
      {message && <p role="status">{message}</p>}
      {error && <div className="error" role="alert">{error}<button className="btn ghost" disabled={busy} onClick={() => { if (leave()) setReload(n => n + 1); }}>再読み込み</button></div>}
      {review?.afterToolbar}
    </div>
    {settings && profile && <ProfileEditor key={staffId} profile={profile} onSave={p => { setProfiles(rows => rows.map(row => row.staff_id === p.staff_id ? p : row)); setSettings(false); }} />}
    {(loading || profileLoading) && <div className="empty no-print">読み込み中…</div>}
    {!loading && snapshot && !settings && <>
      <div className="invoice-documents">
      {!invoice?.approved_at && <div className="invoice-section">
      <form id="invoice-submit-form" className="no-print invoice-editor" onSubmit={e => { e.preventDefault(); void save(); }}>
        {showAuctionWork && <section className="invoice-auction-workdays">
          <h3>ヤフオク入札作業</h3>
          {bidDays && <p className="invoice-auction-guide">実際に作業した日だけにチェックを付けてください。送った日は「作業日」にも入ります。</p>}
          <table className="invoice-auction-calendar">
            <thead><tr><th scope="col">週</th>{auctionWeekdays.map(w => <th scope="col" key={w.dow}>{w.label}</th>)}</tr></thead>
            <tbody>{weeks.map(week => <tr key={week.monday}>
              <th scope="row">{shortDate(week.monday)}〜</th>
              {week.days.map((date, slot) => {
                if (!date) return <td key={slot} className="invoice-auction-cell invoice-auction-blank" />;
                const line = workdays.find(row => row.date === date);
                return <td key={date} className={`invoice-auction-cell${line ? ' checked' : ''}`}>
                  <label><input type="checkbox" aria-label={`${date}を作業日にする`} checked={!!line} disabled={busy || receiptBusy || pdfBusy} onChange={e => toggleWorkday(date, e.target.checked)} /><span>{shortDate(date)}<span className="invoice-auction-weekday">（{auctionWeekdays[slot]?.label}）</span></span></label>
                  {line && <span className="invoice-auction-price"><NumberInput aria-label={`${date}の料金(円)`} comma required min="0" max="10000000" step="1" value={Number.isFinite(line.unit_price) ? line.unit_price : ''} disabled={busy || receiptBusy || pdfBusy} onChange={e => setWorkdayPrice(date, e.target.valueAsNumber)} />円</span>}
                  {!line && bidDays?.planned.includes(date) && !(bidDays.recorded_through && date <= bidDays.recorded_through) && <span className="invoice-auction-planned">予定</span>}
                </td>;
              })}
            </tr>)}</tbody>
          </table>
          <div className="invoice-auction-add"><DateInput aria-label="月水金以外の作業日を追加" min={`${month}-01`} max={`${month}-${String(new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5,7)), 0)).getUTCDate()).padStart(2, '0')}`} value={newWorkday} onChange={e => setNewWorkday(e.target.value)} /><button type="button" className="btn ghost" disabled={busy || !newWorkday || calendarDates.has(newWorkday) || workdays.some(row => row.date === newWorkday)} onClick={addWorkday}>月水金以外の日を追加</button></div>
          {otherWorkdays.length > 0 && <div className="invoice-auction-workday-list">
            {workdayRows.map((row, rowIndex) => <div className="invoice-auction-row" key={rowIndex}>
              {row.map((line, columnIndex) => {
                const dateLabel = line.date ? shortDate(line.date) : '—';
                return <div className="invoice-auction-day" key={line.date ?? `${rowIndex}-${columnIndex}`}>
                  <span>{dateLabel}</span>
                  <NumberInput aria-label={`${line.date ?? '日付未設定'}の料金(円)`} comma required min="0" max="10000000" step="1" value={Number.isFinite(line.unit_price) ? line.unit_price : ''} disabled={busy || receiptBusy || pdfBusy} onChange={e => { const price = e.target.valueAsNumber; setWorkdays(rows => rows.map(r => r === line ? { ...r, unit_price: price } : r)); setDirty(true); setMessage(''); }} />
                  <button type="button" className="invoice-auction-day-remove" aria-label={`${line.date ?? '日付未設定'}の作業日を削除`} disabled={busy} onClick={() => { setWorkdays(rows => rows.filter(r => r !== line)); setDirty(true); }}>×</button>
                </div>;
              })}
            </div>)}
          </div>}
          <p>作業日：{workdays.length}日　作業日分：¥{auctionBasePay.toLocaleString('ja-JP')}{isIshikawa && <>　粗利益の10%：{grossProfitLoading ? '計算中…' : `¥${auctionProfitPay.toLocaleString('ja-JP')}`}</>}</p>
          {(review || staff.role === 'admin') && <BidReportCheck staffId={staffId} month={month} today={japanToday()} checked={workdays.map(row => row.date).filter((date): date is string => !!date)} />}
          {auctionAdjustment > 0 && <p className="error" role="alert">注意：粗利益の10%が作業日分を上回るため、粗利益連動調整 ¥{auctionAdjustment.toLocaleString('ja-JP')} を加算します。</p>}
        </section>}
        <InvoiceExtraRows key={`${staffId}/${month}`} lines={extras} disabled={busy || receiptBusy || pdfBusy} onChange={lines => { setExtras(lines); setDirty(true); setMessage(''); }} onDraftChange={() => setDirty(true)} />
      </form>
      </div>}
      <div className="receipt-section">
      <InvoiceReceipts key={`${staffId}/${month}/${historyMonths[0]}`} staffId={staffId} month={month} historyMonths={review ? undefined : historyMonths} tableTarget={receiptTableTarget} approved={!!invoice?.approved_at} disabled={busy || pdfBusy} onBusyChange={setReceiptBusy} onSavingChange={setReceiptSaving} onRowsChange={setReceiptRows} onChanged={() => { setDirty(true); setMessage(''); }} />
      </div>
      {!invoice?.approved_at && <label className="invoice-note-input no-print"><span className="invoice-note-heading">備考欄</span><textarea form="invoice-submit-form" maxLength={2000} rows={2} value={note} disabled={busy} onChange={e => { setNote(e.target.value); setDirty(true); }} /></label>}
      {review?.afterNote}
      {review && <div ref={setReceiptTableTarget} className="receipt-list-position no-print" />}
      </div>
      {review ? <div className="invoice-review-documents">
        <InvoiceSheet snapshot={snapshot} month={month} issued={issued} extras={invoice?.approved_at ? (snapshot.extras ?? []) : previewExtras} note={note} receipts={claimedReceipts} renderPage={reviewPage('請求書')}/>
        {receiptRows.filter(row=>row.document_type==='invoice').map(row=><InvoiceAttachmentPreview key={row.id} file={row} label="請求書"/>)}
        {claimedReceipts.length>0&&<ReceiptSheets rows={claimedReceipts} month={month} name={snapshot.profile.issuer_name} part="summary" renderPage={reviewPage('領収書')}/>}
        {receiptRows.filter(row=>row.document_type==='receipt').map(row=><InvoiceAttachmentPreview key={row.id} file={row} label="領収書"/>)}
        {claimedReceipts.some(row=>row.mime_type.startsWith('image/'))&&<ReceiptSheets rows={claimedReceipts} month={month} name={snapshot.profile.issuer_name} part="photos" renderPage={reviewPage('領収書の写真PDF')}/>}
        {receiptRows.filter(row=>row.document_type==='receipt_photo'&&!claimedReceipts.some(claim=>claim.id===row.id&&claim.mime_type.startsWith('image/'))).map(row=><InvoiceAttachmentPreview key={row.id} file={row} label="領収書の写真PDF"/>)}
      </div> : <div className="invoice-pdf-previews">
        <div className="invoice-preview is-preview">
          <InvoiceSheet snapshot={snapshot} month={month} issued={issued} extras={invoice?.approved_at ? (snapshot.extras ?? []) : previewExtras} note={note} receipts={claimedReceipts} renderPage={previewPage} />
        </div>
        <ReceiptSheets rows={claimedReceipts} month={month} name={snapshot.profile.issuer_name} renderPage={previewPage} />
      </div>}

    </>}
    </div>
    {!review && <div className={`invoice-summaries no-print${canSeeGrossProfit ? '' : ' invoice-summaries--without-profit'}`}>
      <div ref={setReceiptTableTarget} className="receipt-list-position no-print" />
      {canSeeGrossProfit && <GrossProfitSummary key={`${staffId}/${month}/${reload}`} staffId={staffId} month={profile ? month : ''} />}
      <div className="card"><PackedSummary staffId={staffId} month={historyMonths.at(-1) ?? month} monthCount={historyMonths.length} /></div>
    </div>}
  </section>;
}
