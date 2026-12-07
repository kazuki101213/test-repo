// 2026-12-07 ユーザー指示：請求書・領収書の中のサブタブ「委託業務報酬」。アカウント外注の月の精算と書類①〜④の印刷。
// パソコンは表、スマホはカード（在庫・予備と同じ出し方）。
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { downloadInvoicePdf } from '@bussan/shared';
import MonthInput from '../components/MonthInput';
import DateInput from '../components/DateInput';
import DocumentPreview from '../components/DocumentPreview';
import OutsourcedDocuments from '../components/OutsourcedDocuments';
import { japanToday } from '../invoices';
import type { OutsourcedAccount, OutsourcedAccountDraft, Settlement, StaffOption } from '../outsourced';
import { applyStoreProfile, needsStoreProfile, newAccountDraft, isOutsourcedManager, loadStoreProfile, staffOptions, listOutsourcedAccounts, monthEnd, monthLabel, dayLabel, payoutAccountLabels, payoutDate, payoutPeriod, readSettlement, saveOutsourcedAccount, statusText, yenText } from '../outsourced';
import '../invoice.css';
import '../outsourced.css';

const errorText = (e: unknown) => e instanceof Error ? e.message : '読み込みに失敗しました。';
const previousMonth = () => {
  const [y, m] = japanToday().slice(0, 7).split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 2, 1));
  return date.toISOString().slice(0, 7);
};

// 2026-12-07 ユーザー指示：パソコン（1024px以上）では住所も1行の入力欄にする。
function useWideScreen() {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const update = () => setWide(list.matches);
    update(); list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, []);
  return wide;
}

const fields: [keyof OutsourcedAccountDraft, string, 'text' | 'area' | 'number'][] = [
  ['account_label', 'Amazonアカウント', 'text'], ['shop_name', 'ショップ名', 'text'], ['monthly_fee', '月の利用料（円）', 'number'],
  ['holder_name', 'アカウントの氏名', 'text'], ['holder_postal', 'アカウントの郵便番号', 'text'], ['holder_address', 'アカウントの住所', 'area'],
  ['self_name', '振込先の氏名', 'text'], ['self_postal', '振込先の郵便番号', 'text'], ['self_address', '振込先の住所', 'area'],
  ['bank_name', '振込先の銀行名', 'text'], ['bank_branch', '支店名', 'text'], ['bank_account_type', '口座種別', 'text'],
  ['bank_account_number', '口座番号', 'text'], ['bank_holder', '口座名義', 'text'],
];

// 2026-12-07 ユーザー指示：見られる人は在庫のフィルターと同じく、押すとチェックリストが開く形。長部も選べる。
// 出すのは今いる人（アルファベットの番号がある人）だけ。石川（EE）とコエル（KK）は出さない。
// 2026-12-07 ユーザー指示：グレイス（FF）・和田（GG）・新川（HH）・神谷（JJ）も出さない（閲覧者の一覧からだけ外す）。
const HIDDEN_VIEWER_CODES = ['EE', 'FF', 'GG', 'HH', 'JJ', 'KK'];
export const viewerOptions = (staff: StaffOption[]) => staff.filter(row => /^[A-Z]{2}$/.test(row.code) && !HIDDEN_VIEWER_CODES.includes(row.code));
function ViewerFilter({ staff, value, onChange }: { staff: StaffOption[]; value: string[]; onChange: (ids: string[]) => void }) {
  const container = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => { if (container.current && !container.current.contains(event.target as Node)) container.current.open = false; };
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape' && container.current?.open) container.current.open = false; };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape); };
  }, []);
  const options = viewerOptions(staff);
  const chosen = options.filter(row => value.includes(row.id));
  return <details ref={container} className="inventory-multi-filter outsource-viewer-filter">
    <summary>{chosen.length ? chosen.map(row => row.name).join('・') : '選んでいません'}</summary>
    <div className="inventory-multi-filter-panel">
      <fieldset><legend>このアカウントの閲覧者</legend>
        {options.map(row => <label key={row.id}><input type="checkbox" checked={value.includes(row.id)}
          onChange={e => onChange(e.target.checked ? [...value, row.id] : value.filter(id => id !== row.id))} /><span>{row.display_name || `${row.code} ${row.name}`}</span></label>)}
      </fieldset>
    </div>
  </details>;
}

function AccountEditor({ initial, labels, staff, onSaved, onCancel }: { initial: OutsourcedAccountDraft; labels: string[]; staff: StaffOption[]; onSaved: (a: OutsourcedAccount) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const wide = useWideScreen();
  const amazonLabel = draft.account_label.trim();
  const amazonConnected = ['Amazon1', 'Amazon2'].includes(amazonLabel);
  const readLabel = useRef('');
  const [reading, setReading] = useState(false);
  // 2026-12-07 ユーザー指示：ショップ名・アカウント主の名前・住所は Amazon の登録内容から入れる。
  // ボタンは使わず、Amazon1・Amazon2 で空いている欄があるときに自動で1回読み込む（空いている欄だけ。保存は「保存」を押したとき）。
  // 取り消すのはアカウント名が変わったときと画面を閉じたときだけ（欄が埋まっても読み込み結果は捨てない）。
  useEffect(() => {
    if (!amazonConnected || readLabel.current === amazonLabel || !needsStoreProfile(draft)) return;
    let active = true;
    readLabel.current = amazonLabel; setReading(true); setError(''); setNotice('');
    void loadStoreProfile(amazonLabel).then(profile => {
      if (!active) return;
      setDraft(current => current.account_label.trim() === amazonLabel ? applyStoreProfile(current, profile) : current);
      const missing = [!profile.storeName && 'ショップ名', !(profile.businessName || profile.contactName) && '名前', !(profile.businessAddress || profile.contactAddress) && '住所'].filter(Boolean);
      const failed = [profile.status.participations !== 200 && `ショップ情報（HTTP ${profile.status.participations}）`, profile.status.account !== 200 && `事業者情報（HTTP ${profile.status.account}）`].filter(Boolean);
      if (failed.length) setError(`Amazonの${failed.join('・')}は読めませんでした。読めた分だけ入れています。`);
      setNotice(missing.length ? `空いている欄をAmazonから入れました。${missing.join('・')}はAmazonから取れなかったので、手で入れてください。` : '空いている欄をAmazonから入れました。確かめてから「保存」を押してください。');
    }).catch(e => { if (active) setError(errorText(e)); }).finally(() => { if (active) setReading(false); });
    return () => { active = false; setReading(false); if (readLabel.current === amazonLabel) readLabel.current = ''; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amazonConnected, amazonLabel]);
  return <form className="card outsource-editor no-print" onSubmit={e => {
    e.preventDefault(); setBusy(true); setError('');
    void saveOutsourcedAccount(draft).then(onSaved).catch(e => setError(errorText(e))).finally(() => setBusy(false));
  }}>
    <h2>{initial.id ? 'アカウント情報' : '外注アカウントの登録'}</h2>
    <div className="invoice-fields outsource-fields">
      {fields.map(([key, label, kind]) => <label key={key} className={kind === 'area' ? 'outsource-address' : undefined}>{label}{kind === 'area' && !wide
        ? <textarea rows={2} maxLength={500} value={String(draft[key] ?? '')} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
        : kind === 'number'
          ? <input type="number" min="0" max="1000000" step="1" required value={Number.isFinite(draft.monthly_fee) ? draft.monthly_fee : ''} onChange={e => setDraft({ ...draft, monthly_fee: e.target.valueAsNumber })} />
          : <input type="text" maxLength={kind === 'area' ? 500 : key === 'account_label' ? 100 : 200} required={key === 'account_label'} list={key === 'account_label' ? 'outsource-account-labels' : undefined} value={String(draft[key] ?? '')} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />}</label>)}
      <label className="outsource-viewer-field">閲覧者<ViewerFilter staff={staff} value={draft.viewer_staff_ids} onChange={ids => setDraft(current => ({ ...current, viewer_staff_ids: ids }))} /></label>
      <datalist id="outsource-account-labels">{labels.map(label => <option key={label} value={label} />)}</datalist>
    </div>
    {reading && <p role="status">Amazonから読み込み中…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row"><button className="btn primary" disabled={busy || reading}>保存</button><button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>閉じる</button></div>
  </form>;
}

export default function OutsourcedSettlement() {
  const [accounts, setAccounts] = useState<OutsourcedAccount[] | null>(null);
  const [labels, setLabels] = useState<string[]>([]);
  const [accountId, setAccountId] = useState('');
  const [month, setMonth] = useState(previousMonth);
  const [issued, setIssued] = useState(() => monthEnd(previousMonth()));
  const [settlement, setSettlement] = useState<Settlement | null>(null);
  const [editing, setEditing] = useState<OutsourcedAccountDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [error, setError] = useState('');
  const [manager, setManager] = useState(false);
  const [staff, setStaff] = useState<StaffOption[]>([]);

  useEffect(() => {
    let active = true;
    void isOutsourcedManager().then(async isManager => {
      if (!active) return;
      setManager(isManager);
      if (isManager) {
        const [names, people] = await Promise.all([payoutAccountLabels(), staffOptions()]);
        if (active) { setLabels(names); setStaff(people); }
      }
    }).catch(e => active && setError(errorText(e)));
    void listOutsourcedAccounts().then(rows => {
      if (!active) return;
      setAccounts(rows);
      setAccountId(current => current || rows.find(row => row.active)?.id || rows[0]?.id || '');
    }).catch(e => active && setError(errorText(e)));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!accountId || !month) { setSettlement(null); return; }
    let active = true;
    setLoading(true); setError('');
    void readSettlement(accountId, month).then(s => { if (active) setSettlement(s); })
      .catch(e => { if (active) { setSettlement(null); setError(errorText(e)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [accountId, month, accounts]);

  async function savePdf() {
    if (!settlement || pdfBusy) return;
    setPdfBusy(true); setError('');
    try {
      await new Promise<void>(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      const sheets = Array.from(document.querySelectorAll<HTMLElement>('.outsource-documents .outsource-sheet'));
      await downloadInvoicePdf(sheets, [], `委託業務報酬_${settlement.account.account_label}_${month}.pdf`);
    } catch (e) { setError(errorText(e)); } finally { setPdfBusy(false); }
  }

  const account = accounts?.find(row => row.id === accountId);
  const renderPage = (page: ReactNode, index: number) => <DocumentPreview key={index}>{page}</DocumentPreview>;
  return <section className="outsource-settlement">
    <div className="card no-print">
      <div className="invoice-toolbar outsource-toolbar">
        <label>アカウント<select value={accountId} disabled={!accounts?.length} onChange={e => setAccountId(e.target.value)}>
          {!accounts?.length && <option value="">未登録</option>}
          {accounts?.map(row => <option key={row.id} value={row.id}>{row.account_label}{row.holder_name ? `（${row.holder_name}）` : ''}</option>)}
        </select></label>
        <label>対象月<MonthInput aria-label="精算の対象月" required value={month} onChange={e => { if (e.target.value) { setMonth(e.target.value); setIssued(monthEnd(e.target.value)); } }} /></label>
        <label>発行日<DateInput required value={issued} onChange={e => setIssued(e.target.value)} /></label>
        <div className="invoice-toolbar-actions">
          {manager && <button type="button" className="btn" disabled={!account} onClick={() => account && setEditing(account)}>アカウント情報</button>}
          {manager && <button type="button" className="btn" onClick={() => setEditing({ ...newAccountDraft(accounts ?? []), viewer_staff_ids: staff.filter(row => row.code === 'AA').map(row => row.id) })}>アカウントを追加</button>}
          <button type="button" className="btn" disabled={!settlement} onClick={() => window.print()}>印刷</button>
          <button type="button" className="btn primary" disabled={!settlement || pdfBusy} onClick={() => void savePdf()}>{pdfBusy ? 'PDFを作成中…' : 'PDF保存'}</button>
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {accounts && !accounts.length && !editing && <p>{manager ? '外注アカウントはまだ登録されていません。「アカウントを追加」から登録してください。' : '見られる外注アカウントはありません。'}</p>}
    </div>
    {editing && <AccountEditor key={editing.id ?? 'new'} initial={editing} labels={labels} staff={staff} onCancel={() => setEditing(null)}
      onSaved={saved => { setAccounts(rows => { const rest = (rows ?? []).filter(row => row.id !== saved.id); return [...rest, saved].sort((a, b) => a.account_label.localeCompare(b.account_label)); }); setAccountId(saved.id); setEditing(null); }} />}
    {loading && <p className="no-print">読み込み中…</p>}
    {settlement && !loading && <>
      <div className="card no-print outsource-summary">
        <h2>{monthLabel(month)}の精算（{settlement.account.account_label}）</h2>
        <div className="outsource-kpis">
          <div><span>入金合計</span><strong>{yenText(settlement.total)}</strong></div>
          <div><span>利用料</span><strong>−{yenText(settlement.fee)}</strong></div>
          <div><span>振り込んでもらう額</span><strong>{yenText(settlement.amount)}</strong></div>
          <div><span>支払期限</span><strong>{dayLabel(settlement.due_date)}</strong></div>
        </div>
        {settlement.payouts.some(p => p.counted && p.fund_transfer_status !== 'Succeeded') && <p className="error" role="alert">まだ入金が確かめられていない回（振込中など）が入っています。アカウントの口座に入金されたのを確かめてから印刷してください。振込に失敗した場合は、この月から自動で外れます。</p>}
        <p className="sub">{dayLabel(month + '-01')}〜{dayLabel(settlement.closing_date)}にAmazonが振り込んだ回の合計です。振込に失敗した回は、足し戻して実際に振り込んだ月に入ります。</p>
        <div className="spare-desktop-table"><table aria-label="入金の一覧"><thead><tr><th>振込日</th><th>決済期間</th><th>追跡ID</th><th>状態</th><th>支払金額</th></tr></thead>
          <tbody>{settlement.payouts.length ? settlement.payouts.map(p => <tr key={p.group_id} className={p.counted ? '' : 'outsource-excluded'}>
            <td>{payoutDate(p)}</td><td>{payoutPeriod(p)}</td><td>{p.trace_id || '—'}</td><td>{statusText(p)}</td><td className="num">{yenText(p.total)}</td></tr>)
            : <tr><td colSpan={5}>この月の入金はありません。</td></tr>}</tbody></table></div>
        <div className="spare-list spare-mobile-list">{settlement.payouts.length ? settlement.payouts.map(p => <div className={`spare-row${p.counted ? '' : ' outsource-excluded'}`} key={p.group_id}>
          <div className="spare-row-heading"><strong>{yenText(p.total)}</strong> <span className="badge">{statusText(p)}</span></div>
          <div>振込日：{payoutDate(p)}</div>
          <div>決済期間：{payoutPeriod(p)}</div>
          <div>追跡ID：{p.trace_id || '—'}</div>
        </div>) : <p>この月の入金はありません。</p>}</div>
      </div>
      <div className="outsource-previews"><OutsourcedDocuments s={settlement} issued={issued} renderPage={renderPage} /></div>
    </>}
  </section>;
}
