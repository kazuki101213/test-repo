import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { staffDisplayName, yen } from '@bussan/shared';
import type { Product, ProductOption, Staff } from '@bussan/shared';
import { createProduct, updateProductNotifyMuted, deleteProductOptions, deleteProducts, updateProductOption, type ProductOptionField, fetchProductCatalogOwners, fetchFurimaWatchStock, fetchProductSaleHistory, fetchProductSaleSummaries, type ProductCatalogOwner, type ProductSaleSummary, fetchProducts, updateProductField, updateProductDetails, updateProductShippingSettings, type ProductDetailsInput, type ProductField, type ProductRegistrationInput, type ProductSaleHistory, ruleProfitRate } from '../api';
import { downloadCsv } from '../csv';
import { errorMessage } from '../errorMessage';
import { mercariSearchUrl } from '../mercariSearch';
import { furimaWatchCsvRows } from '../furimaWatchCsv';
import { PRODUCT_GENRES, PRODUCT_SHIPPING_CATEGORIES, PRODUCT_SHIPPING_SIZES, PRODUCT_TURNOVER } from '../productEstimates';
import ColoredLabel from '../components/ColoredLabel';
import { SearchJumpNav, useSearchJump } from '../hooks/useSearchJump';
import { useTaskConfirmation } from '../components/TaskConfirmation';
import '../components/ExpenseSelection.css';
import './ProductSelection.css';
import NumberInput from '../../../delivery/src/components/NumberInput';

const emptyProduct: ProductRegistrationInput = {
  asin: '', model_no: '', maker: '', genre: '', turnover: '', list_price: '', target_profit_rate: '',
  shipping_category: '', shipping_size: '', color: '', variant_label: '', note: '',
};
/** 番号の表示。品番だけ（通りが複数あってもハイフンは付けない）。 */
const optionFieldLabel = (field: ProductOptionField) =>
  field === 'label' ? '付属品・状態' : field === 'list_price' ? '販売想定金額' : field === 'note' ? 'メモ' : '利益率（%）';
const productNumberLabel = (productNo: number | null | undefined) =>
  productNo == null ? '—' : String(productNo); // 2026-11-30 ハイフン（95-2など）は付けない
const activeOptions = (product: Product) => (product.product_options ?? []).filter(option => option.is_active).sort((a, b) => a.variant_no - b.variant_no);
const shippingSizeLabel = (size: string) => /^\d+$/.test(size) ? `${size}サイズ` : size;

export default function Products({ me }: { me: Staff }) {
  const confirmation = useTaskConfirmation();
  const [rows, setRows] = useState<Product[]>([]);
  const [salesByProduct, setSalesByProduct] = useState<Record<string, ProductSaleHistory[]>>({});
  const [summaries,setSummaries]=useState<Record<string,ProductSaleSummary>>({});
  const [historyLoading,setHistoryLoading]=useState(false);
  const [historyError,setHistoryError]=useState('');
  const [historyProduct, setHistoryProduct] = useState<Product | null>(null);
  const [query, setQuery] = useState('');
  const [owners, setOwners] = useState<ProductCatalogOwner[]>([me]);
  const [ownerFilter, setOwnerFilter] = useState(me.id);
  const [ownerError, setOwnerError] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [newProduct, setNewProduct] = useState(emptyProduct);
  const [editing, setEditing] = useState<{ product: Product; field: ProductField; value: string } | null>(null);
  const [optionEditing, setOptionEditing] = useState<{ option: ProductOption; asin: string; turnover: string | null; field: ProductOptionField; value: string } | null>(null);
  const [fullEditProduct, setFullEditProduct] = useState<Product | null>(null);
  const [fullEditDraft, setFullEditDraft] = useState<ProductDetailsInput | null>(null);
  const [sizeEditProduct, setSizeEditProduct] = useState<Product | null>(null);
  const [sizeEditDraft, setSizeEditDraft] = useState<{ shipping_category: string; shipping_size: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const deleteLock = useRef(false);
  const [message, setMessage] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    let active = true;
    void fetchProductCatalogOwners().then(result => {
      if (active) setOwners(result);
    }).catch(() => {
      if (active) setOwnerError('管理者一覧を読み込めませんでした。画面を再読み込みしてください。');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const id = setTimeout(() => {
      // 2026-12-06 ユーザー指示：一覧は検索で絞り込まず全部出し、当たった商品までスクロールする（当たりは下で別に読む）。
      fetchProducts(undefined, ownerFilter || undefined)
        .then(async products => {
          if (cancelled) return;
          setRows(products);
          const summaries = await fetchProductSaleSummaries(products);
          if (cancelled) return;
          setSummaries(Object.fromEntries(summaries.map(row=>[row.product_id,row])));
          setError(null);
        })
        .catch((e) => { if (!cancelled) setError(errorMessage(e)); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 250);
    return () => { cancelled = true; clearTimeout(id); };
  }, [ownerFilter, revision]);

  // 検索に当たった商品（検索の決まりは今までと同じ fetchProducts のもの）。
  const searchText = query.trim();
  const [hitState, setHitState] = useState<{ key: string; ids: Set<string> } | null>(null);
  const hitKey = `${ownerFilter}|${searchText}|${revision}`;
  useEffect(() => {
    if (!searchText) { setHitState(null); return; }
    let cancelled = false;
    const id = setTimeout(() => {
      fetchProducts(searchText, ownerFilter || undefined)
        .then(products => { if (!cancelled) setHitState({ key: hitKey, ids: new Set(products.map(product => product.id)) }); })
        .catch(e => { if (!cancelled) { setError(errorMessage(e)); setHitState({ key: hitKey, ids: new Set() }); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(id); };
  }, [searchText, ownerFilter, revision, hitKey]);
  const hitIds = searchText && hitState?.key === hitKey ? hitState.ids : null;
  const rowIds = rows.map(row => row.id);
  const jump = useSearchJump(rowIds, hitIds, `${ownerFilter}|${searchText}`);

  useEffect(()=>{
    if(!historyProduct)return;
    let active=true;setHistoryLoading(true);setHistoryError('');
    void fetchProductSaleHistory([historyProduct]).then(rows=>{
      if(active)setSalesByProduct({[historyProduct.id]:rows.sort((a,b)=>b.sold_on.localeCompare(a.sold_on)||a.id.localeCompare(b.id))});
    }).catch(e=>{if(active)setHistoryError(errorMessage(e));})
      .finally(()=>{if(active)setHistoryLoading(false);});
    return()=>{active=false;};
  },[historyProduct,revision]);

  async function saveEdit() {
    if (!editing) return;
    setBusy(true); setError(null);
    try { await updateProductField(editing.product, editing.field, editing.value); setEditing(null); setRevision(n => n + 1); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function saveOptionEdit() {
    if (!optionEditing) return;
    setBusy(true); setError(null);
    try { await updateProductOption(optionEditing.option, optionEditing.asin, optionEditing.field, optionEditing.value, optionEditing.turnover); setOptionEditing(null); setRevision(n => n + 1); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function addProduct() {
    setBusy(true); setError(null);
    try {
      await createProduct(newProduct);
      setNewProduct(emptyProduct);
      if (ownerFilter && ownerFilter !== me.id) showOwner(me.id);
      setRevision(n => n + 1);
    }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  function startFullEdit(product: Product) {
    setError(null);
    setFullEditProduct(product);
    setFullEditDraft({
      product_no: String(product.product_no ?? ''), asin: product.asin, model_no: product.model_no ?? '', maker: product.maker ?? '', genre: product.genre ?? '',
      turnover: product.turnover ?? '', shipping_category: product.shipping_category ?? '', shipping_size: product.shipping_size ?? '',
      list_price: String(product.list_price ?? ''), payout_estimate: String(product.payout_estimate ?? ''), target_profit_rate: String(product.target_profit_rate ?? ''), target_cost: String(product.target_cost ?? ''),
      has_sold_before: String(product.has_sold_before),
    });
  }

  async function saveFullEdit() {
    if (!fullEditProduct || !fullEditDraft) return;
    setBusy(true); setError(null);
    try { await updateProductDetails(fullEditProduct, fullEditDraft); setFullEditProduct(null); setFullEditDraft(null); setRevision(n => n + 1); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  function startSizeEdit(product: Product) {
    setError(null);
    setSizeEditProduct(product);
    setSizeEditDraft({ shipping_category: product.shipping_category ?? '', shipping_size: product.shipping_size ?? '' });
  }

  async function saveSizeEdit() {
    if (!sizeEditProduct || !sizeEditDraft) return;
    setBusy(true); setError(null);
    try { await updateProductShippingSettings(sizeEditProduct, sizeEditDraft); setSizeEditProduct(null); setSizeEditDraft(null); setRevision(n => n + 1); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function toggleNotifyMuted(product: Product, muted: boolean) {
    setBusy(true); setError(null);
    try {
      await updateProductNotifyMuted(product, muted);
      setRows(current => current.map(row => row.id === product.id ? { ...row, notify_muted: muted } : row));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function exportFurimaWatchCsv() {
    setExporting(true);
    setExportError('');
    setMessage('');
    try {
      const csvRows = furimaWatchCsvRows(rows, await fetchFurimaWatchStock());
      if (!csvRows.length) throw new Error('型番と仕入れ目標金額が設定された商品がありません。');
      downloadCsv('furimawatch.csv', csvRows);
      const skipped = rows.filter(row => !row.model_no?.trim() || !(row.target_cost && row.target_cost > 0)).length;
      if (skipped) setMessage(`型番または仕入れ目標金額が未設定の商品${skipped}件を除いて出力しました。`);
    } catch (cause) {
      setExportError('フリマウォッチCSVを出力できませんでした。' + (errorMessage(cause)));
    } finally {
      setExporting(false);
    }
  }

  function showOwner(id: string) {
    setLoading(true);
    setRows([]);
    setSelected(new Set());
    setError(null);
    setMessage('');
    setOwnerFilter(id);
  }

  const ownerNames = new Map(owners.map(owner => [owner.id, staffDisplayName(owner)]));
  const ownerOption = (owner: ProductCatalogOwner) => <option key={owner.id} value={owner.id}>{ownerNames.get(owner.id)}</option>;
  const selectedRows = rows.filter(row => selected.has(row.id));
  const selectedOptions = rows.flatMap(row => activeOptions(row).filter(option => selected.has('opt:' + option.id)).map(option => ({ row, option })));
  // 品番は管理者ごとに1から振る（2026-11-25）。番号はハイフンを付けず品番だけ（2026-11-30）。
  function askDelete() {
    if ((!selectedRows.length && !selectedOptions.length) || loading || busy || deleting) return;
    let remaining = selectedRows.map(row => row.id);
    const optionIds = selectedOptions.map(({ option }) => option.id);
    const names = [...selectedRows.map(row => `${row.model_no || row.asin}（${row.asin}）`), ...selectedOptions.map(({ row, option }) => `${row.model_no || row.asin} ${option.label}`)];
    confirmation.ask(`商品リスト ${names.length}件の削除：${names.join('、')}`, async () => {
      if (deleteLock.current) return;
      deleteLock.current = true; setDeleting(true); setError(null); setMessage('');
      try {
        if (optionIds.length) {
          const removed = new Set(await deleteProductOptions(optionIds));
          setSelected(current => new Set([...current].filter(id => !removed.has(id.replace(/^opt:/, '')))));
          if (removed.size < optionIds.length) throw new Error(`${optionIds.length - removed.size}件は削除できません。すでに削除済みか、削除権限がありません。`);
        }
        const deleted = new Set(await deleteProducts(remaining));
        setRows(current => current.filter(row => !deleted.has(row.id)));
        setSelected(current => new Set([...current].filter(id => !deleted.has(id))));
        remaining = remaining.filter(id => !deleted.has(id));
        setRevision(n => n + 1);
        if (remaining.length) throw new Error(`${remaining.length}件は在庫とつながっているため削除できませんでした。`);
        setMessage('選択した商品を商品リストから削除しました。');
      } finally { deleteLock.current = false; setDeleting(false); }
    }, '削除すると元に戻せません。在庫とつながっている商品は削除されません。');
  }

  const fieldLabels: Record<ProductField, string> = {
    product_no: '品番', asin: 'ASIN', model_no: '型番', maker: 'メーカー', genre: 'ジャンル', color: '色', variant_label: '付属品・状態',
    turnover: '回転', list_price: '販売想定金額', payout_estimate: '振込想定金額', target_profit_rate: '利益率（%）', target_cost: '仕入れ目標金額',
    has_sold_before: '実績', note: 'メモ',
  };
  const startEdit = (product: Product, field: ProductField) => setEditing({ product, field, value: String(product[field] ?? '') });
  const cell = (product: Product, field: ProductField, label: ReactNode) => <button className="inventory-cell-edit" onClick={() => startEdit(product, field)}>{label}</button>;
  const recentAmazonAverage = (productId: string) => {
    const summary=summaries[productId];
    return summary?.amazon_count && summary.amazon_average!==null ? {amount:summary.amazon_average,count:summary.amazon_count}:null;
  };

  return (
    <>
      {confirmation.confirmation}
      <div className="dashboard-workspace with-expense product-workspace registration-workspace"><section className="card dashboard-content product-list">

      <div className="toolbar product-search-toolbar">
        <select aria-label="商品リストの表示対象" value={ownerFilter} disabled={busy || deleting || confirmation.pending} onChange={event => showOwner(event.target.value)}>
          <option value="">全員</option>
          {owners.map(ownerOption)}
        </select>
        <input type="search" aria-label="商品リストを検索" placeholder="検索" value={query} disabled={deleting || confirmation.pending} onChange={event => { setSelected(new Set()); setQuery(event.target.value); }} />
        <SearchJumpNav active={!!searchText} loading={loading || !hitIds} jump={jump} />
        <button type="button" className="btn" title="フリマウォッチ用CSV" disabled={loading || exporting || deleting || !rows.length} onClick={() => void exportFurimaWatchCsv()}>{exporting ? '出力中…' : 'CSV'}</button>
        <button type="button" className="btn" disabled={loading || busy || deleting || confirmation.pending || (!selectedRows.length && !selectedOptions.length)} onClick={askDelete}>削除</button>
        <span className="sub product-result-count">{rows.length} 件</span>
      </div>

      {error && <div className="error">{error}</div>}
      {exportError && <div className="error" role="alert">{exportError}</div>}
      {ownerError && <div className="error" role="alert">{ownerError}</div>}
      {message && <p role="status">{message}</p>}

      <div className="scroll product-list-scroll">
        <table className="products-table product-catalog-table" aria-label="商品リスト">
          <thead>
            <tr>
              <th className="num">品番</th><th>ASIN</th><th>型番</th><th>メーカー</th><th>色</th><th>付属品・状態</th>
              {!ownerFilter && <th>管理者</th>}<th>ジャンル</th><th>回転</th><th>Amazon販売価格</th>
              <th className="num">販売想定金額</th><th className="num">振込想定金額</th><th className="num">利益率</th><th className="num">利益想定金額</th>
              <th className="num">仕入れ目標金額</th><th className="num" title="今の販売先がAmazon（FBA・自己発送）で、まだ売れていない在庫（受取前・検品中・商品登録前・出品中）">Amazon在庫</th><th>実績</th><th>サイズ</th><th>メモ</th><th title="チェックを付けた商品はフリマウォッチで通知しません">通知しない</th><th aria-label="選択" />
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (<Fragment key={p.id}>
              <tr className={jump.hitClass(p.id).trim() || undefined} data-search-id={p.id}>
                <td className="num"><button type="button" className="inventory-cell-edit" title="クリックして商品情報全体を編集" onClick={() => startFullEdit(p)}>{productNumberLabel(p.product_no)}</button></td>
                <td><span className="reference-value">{cell(p, 'asin', p.asin)}<a className="inline-reference-link" href={p.amazon_url} target="_blank" rel="noreferrer" aria-label={`${p.asin}をAmazonで開く`}><span className="external-link-arrow" aria-hidden="true" /></a></span></td>
                <td>{p.model_no?.trim() ? <span className="reference-value">{cell(p, 'model_no', p.model_no)}<a className="inline-reference-link" href={mercariSearchUrl(p.model_no, { market: p.list_price, target: p.target_cost })} target="_blank" rel="noreferrer" aria-label={`${p.model_no}をメルカリで検索`}><span className="external-link-arrow" aria-hidden="true" /></a></span> : cell(p, 'model_no', '—')}</td>
                <td>{cell(p, 'maker', p.maker ?? '—')}</td>
                <td>{cell(p, 'color', p.color?.trim() || '—')}</td>
                <td>{cell(p, 'variant_label', p.variant_label?.trim() || '—')}</td>
                {!ownerFilter && <td>{ownerNames.get(p.owner_staff_id ?? '') ?? '—'}</td>}
                <td>{cell(p, 'genre', p.genre ?? '—')}</td>
                <td>{cell(p, 'turnover', p.turnover ?? '—')}</td>
                <td>{(() => {
                  const average = recentAmazonAverage(p.id);
                  const historyCount = summaries[p.id]?.history_count ?? 0;
                  return historyCount > 0
                    ? <button className="inventory-cell-edit" title={average ? '直近' + average.count + '件のAmazon販売価格の平均' : '販売履歴を表示'} onClick={() => setHistoryProduct(p)}>
                        {average ? yen(average.amount) : '—'}{average ? <small>（{average.count}件）</small> : null}
                      </button>
                    : '—';
                })()}</td>
                <td className="num">{cell(p, 'list_price', yen(p.list_price))}</td>
                <td className="num">{cell(p, 'payout_estimate', yen(p.payout_estimate))}</td>
                <td className="num">{cell(p, 'target_profit_rate', p.target_profit_rate != null ? p.target_profit_rate + '%' : p.payout_estimate != null ? ruleProfitRate(p.payout_estimate, p.turnover ?? null) + '%' : '—')}</td>
                {/* 利益想定金額 ＝ 振込想定金額 − 仕入れ目標金額（2026-11-24 ユーザー指定） */}
                <td className="num">{p.payout_estimate != null && p.target_cost != null ? yen(p.payout_estimate - p.target_cost) : '—'}</td>
                <td className="num" style={{ color: 'var(--accent)' }}>{cell(p, 'target_cost', yen(p.target_cost))}</td>
                {/* 2026-12-09 ユーザー指示：仕入れ目標金額の右に、販売先がAmazonの今の在庫数 */}
                <td className="num">{summaries[p.id] ? (summaries[p.id]?.amazon_stock ?? 0) + '点' : '—'}</td>
                <td>{cell(p, 'has_sold_before', p.has_sold_before ? '有' : '無')}</td>
                <td><button type="button" className="inventory-cell-edit" title="クリックしてサイズ区分・配送サイズを変更" onClick={() => startSizeEdit(p)}>{p.shipping_category ? `${p.shipping_category === '小' ? (p.amazon_size_tier ?? 'Amazonの区分（未取得）') : p.shipping_category} ${p.shipping_size ? shippingSizeLabel(p.shipping_size) : '未設定'}` : p.shipping_size ? shippingSizeLabel(p.shipping_size) : '未設定'}</button></td>
                {/* 2026-12-07 ユーザー指示：サイズの右にメモ。押すと変更できる。 */}
                <td className="product-note"><button type="button" className={'inventory-cell-edit' + (p.note ? '' : ' note-empty')} title={p.note ? p.note + '\n（クリックで全文・変更）' : 'クリックしてメモを書く'} onClick={() => startEdit(p, 'note')}>{p.note ? p.note.replace(/\s+/g, ' ') : '未記入'}</button></td>
                <td><label className="expense-selection" title="チェックを付けるとフリマウォッチで通知しません"><input type="checkbox" aria-label={`${p.model_no || p.asin}（${p.asin}）を通知しない`} checked={Boolean(p.notify_muted)} disabled={loading || busy || deleting || confirmation.pending} onChange={event => void toggleNotifyMuted(p, event.target.checked)} /></label></td>
                <td><label className="expense-selection"><input type="checkbox" aria-label={`${p.model_no || p.asin}（${p.asin}）を選択`} checked={selected.has(p.id)} disabled={loading || busy || deleting || confirmation.pending} onChange={event => { const checked = event.target.checked; setSelected(current => { const next = new Set(current); if (checked) next.add(p.id); else next.delete(p.id); return next; }); }} /></label></td>
              </tr>
              {activeOptions(p).map(option => {
                const editOption = (field: ProductOptionField) => setOptionEditing({ option, asin: p.asin, turnover: p.turnover ?? null, field, value: String(option[field] ?? '') });
                return <tr key={option.id} className="product-option-row">
                  {/* 2026-12-22 通りは自分の品番（商品と重ならない番号）を出す */}
                  <td className="num">{productNumberLabel(option.product_no ?? null)}</td>
                  <td className="sub">{p.asin}</td><td className="sub">{p.model_no ?? ''}</td><td />
                  <td className={option.color?.trim() ? '' : 'sub'}>{option.color?.trim() || p.color?.trim() || ''}</td>
                  <td><button className="inventory-cell-edit" onClick={() => editOption('label')}>{option.label || '—'}</button></td>
                  {!ownerFilter && <td />}<td /><td className={option.turnover ? '' : 'sub'}>{option.turnover ?? p.turnover ?? ''}</td><td />
                  <td className="num"><button className="inventory-cell-edit" onClick={() => editOption('list_price')}>{yen(option.list_price)}</button></td>
                  <td className="num">{yen(option.payout_estimate)}</td>
                  <td className="num"><button className="inventory-cell-edit" onClick={() => editOption('target_profit_rate')}>{option.target_profit_rate != null ? option.target_profit_rate + '%' : option.payout_estimate != null ? ruleProfitRate(option.payout_estimate, option.turnover ?? p.turnover ?? null) + '%' : '—'}</button></td>
                  <td className="num">{option.payout_estimate != null && option.target_cost != null ? yen(option.payout_estimate - option.target_cost) : '—'}</td>
                  <td className="num" style={{ color: 'var(--accent)' }}>{yen(option.target_cost)}</td>
                  <td /><td /><td />
                  <td className="product-note"><button type="button" className={'inventory-cell-edit' + (option.note ? '' : ' note-empty')} title={option.note ? option.note + '\n（クリックで全文・変更）' : 'クリックしてメモを書く'} onClick={() => editOption('note')}>{option.note ? option.note.replace(/\s+/g, ' ') : '未記入'}</button></td>
                  <td />
                  <td><label className="expense-selection"><input type="checkbox" aria-label={`${p.model_no || p.asin} ${option.label}を選択`} checked={selected.has('opt:' + option.id)} disabled={loading || busy || deleting || confirmation.pending} onChange={event => { const checked = event.target.checked; setSelected(current => { const next = new Set(current); if (checked) next.add('opt:' + option.id); else next.delete('opt:' + option.id); return next; }); }} /></label></td>
                </tr>;
              })}
            </Fragment>))}
          </tbody>
        </table>
      </div>
      </section>
      <form className="card product-entry registration-sidebar registration-form" aria-label="商品登録" onSubmit={event => { event.preventDefault(); if (!busy) void addProduct(); }}>
        <div className="toolbar"><h2>商品登録</h2></div>
        <fieldset className="product-registration-fields registration-fields" disabled={busy}>
          {([['asin', 'ASIN'], ['model_no', '型番'], ['maker', 'メーカー'], ['color', '色（任意）'], ['variant_label', '付属品・状態（任意）']] as const).map(([field, label]) =>
            <label className="field" key={field}><span>{label}</span><input value={newProduct[field]} onChange={e => setNewProduct(current => ({ ...current, [field]: e.target.value }))} /></label>)}
          <label className="field"><span>ジャンル</span><select value={newProduct.genre} onChange={e => setNewProduct(current => ({ ...current, genre: e.target.value }))}>
            <option value="">未設定</option>{PRODUCT_GENRES.map(genre => <option key={genre}>{genre}</option>)}
          </select></label>
          <label className="field"><span>回転</span><select value={newProduct.turnover} onChange={e => setNewProduct(current => ({ ...current, turnover: e.target.value }))}>
            <option value="">未設定</option>{PRODUCT_TURNOVER.map(turnover => <option key={turnover}>{turnover}</option>)}
          </select></label>
          <label className="field"><span>販売想定金額</span><NumberInput comma min={0} step={1} value={newProduct.list_price} onChange={e => setNewProduct(current => ({ ...current, list_price: e.target.value }))} /></label>
          <label className="field"><span>利益率（%）</span><NumberInput min={0} max={99} step={1} placeholder="空欄＝ルール" value={newProduct.target_profit_rate} onChange={e => setNewProduct(current => ({ ...current, target_profit_rate: e.target.value }))} /></label>
          <label className="field"><span>サイズ区分</span><select value={newProduct.shipping_category} onChange={e => {
            const category = e.target.value;
            setNewProduct(current => ({ ...current, shipping_category: category, shipping_size: PRODUCT_SHIPPING_CATEGORIES.find(option => option.value === category)?.defaultSize ?? current.shipping_size }));
          }}>
            <option value="">未設定</option>{PRODUCT_SHIPPING_CATEGORIES.map(({ value, label }) => <option value={value} key={value}>{label}</option>)}
          </select></label>
          <label className="field"><span>配送サイズ</span><select value={newProduct.shipping_size} onChange={e => setNewProduct(current => ({ ...current, shipping_size: e.target.value }))}>
            <option value="">未設定</option>{PRODUCT_SHIPPING_SIZES.map(size => <option value={size} key={size}>{shippingSizeLabel(size)}</option>)}
          </select></label>
          <label className="field"><span>メモ（任意）</span><textarea rows={2} maxLength={500} value={newProduct.note ?? ''} onChange={e => setNewProduct(current => ({ ...current, note: e.target.value }))} /></label>
          <div className="field"><span>振込想定金額</span><output aria-label="振込想定金額">登録時にAmazonの手数料で計算</output></div>
          <div className="field"><span>仕入れ目標金額</span><output aria-label="仕入れ目標金額">登録時に計算</output></div>
        </fieldset>
        <div className="toolbar registration-actions"><button type="submit" className="btn primary" disabled={busy}>{busy ? '登録中…' : '商品登録'}</button></div>
        {error && <div className="error" role="alert">{error}</div>}
      </form>
      </div>
      {fullEditProduct && fullEditDraft && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="商品情報全体を編集"><div className="card inventory-comment-panel product-full-edit-panel">
        <h3>商品情報を編集</h3><p className="sub">品番 {fullEditDraft.product_no || '未設定'} ・ {fullEditDraft.model_no || fullEditDraft.asin}</p>
        <div className="product-full-edit-grid">
          {([['product_no','品番'],['asin','ASIN'],['model_no','型番'],['maker','メーカー'],['genre','ジャンル'],['list_price','販売想定金額'],['payout_estimate','振込想定金額'],['target_profit_rate','利益率（%）'],['target_cost','仕入れ目標金額']] as const).map(([key,label]) => <label className="field" key={key}><span>{label}</span>{(['product_no','list_price','payout_estimate','target_profit_rate','target_cost'] as string[]).includes(key) ? <NumberInput comma={['list_price','payout_estimate','target_cost'].includes(key)} min={key === 'product_no' ? 1 : 0} max={key === 'target_profit_rate' ? 99 : undefined} value={fullEditDraft[key]} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, [key]: e.target.value }))} /> : <input type="text" value={fullEditDraft[key]} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, [key]: e.target.value }))} />}</label>)}
          <label className="field"><span>回転</span><select value={fullEditDraft.turnover} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, turnover: e.target.value }))}><option value="">未設定</option>{['高','中','低'].map(v => <option key={v}>{v}</option>)}</select></label>
          <label className="field"><span>実績</span><select value={fullEditDraft.has_sold_before} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, has_sold_before: e.target.value }))}><option value="false">無</option><option value="true">有</option></select></label>
          <label className="field"><span>サイズ区分</span><select value={fullEditDraft.shipping_category} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, shipping_category: e.target.value, shipping_size: e.target.value === 'モ' ? '140' : e.target.value === 'ブ' ? '100' : e.target.value === '小' ? '' : current.shipping_size }))}><option value="">未設定</option><option value="モ">モニター（モ）</option><option value="ブ">ブルーレイレコーダー（ブ）</option><option value="小">小物（小）</option></select></label>
          <label className="field"><span>配送サイズ</span><select value={fullEditDraft.shipping_size} disabled={busy} onChange={e => setFullEditDraft(current => current && ({ ...current, shipping_size: e.target.value }))}><option value="">未設定</option>{PRODUCT_SHIPPING_SIZES.map(v => <option key={v} value={v}>{v}{/^\d+$/.test(v) ? 'サイズ' : ''}</option>)}</select></label>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="toolbar save-close-actions"><button className="btn primary" disabled={busy} onClick={() => void saveFullEdit()}>{busy ? '保存中…' : '保存'}</button><button className="btn" disabled={busy} onClick={() => { setFullEditProduct(null); setFullEditDraft(null); }}>閉じる</button></div>
      </div></div>}
      {sizeEditProduct && sizeEditDraft && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="サイズ区分と配送サイズを編集"><div className="card inventory-comment-panel">
        <h3>サイズ設定を編集</h3><p className="sub">品番 {sizeEditProduct.product_no ?? '未設定'} ・ {sizeEditProduct.model_no || sizeEditProduct.asin}</p>
        <label className="field"><span>サイズ区分</span><select value={sizeEditDraft.shipping_category} disabled={busy} onChange={e => setSizeEditDraft(current => current && ({ ...current, shipping_category: e.target.value, shipping_size: e.target.value === 'モ' ? '140' : e.target.value === 'ブ' ? '100' : e.target.value === '小' ? '' : current.shipping_size }))}><option value="">未設定</option><option value="モ">モニター（モ）</option><option value="ブ">ブルーレイレコーダー（ブ）</option><option value="小">小物（小）</option></select></label>
        <label className="field"><span>配送サイズ</span><select value={sizeEditDraft.shipping_size} disabled={busy} onChange={e => setSizeEditDraft(current => current && ({ ...current, shipping_size: e.target.value }))}><option value="">未設定</option>{PRODUCT_SHIPPING_SIZES.map(v => <option key={v} value={v}>{v}{/^\d+$/.test(v) ? 'サイズ' : ''}</option>)}</select></label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="toolbar save-close-actions"><button className="btn primary" disabled={busy} onClick={() => void saveSizeEdit()}>{busy ? '保存中' : '保存'}</button><button className="btn" disabled={busy} onClick={() => { setSizeEditProduct(null); setSizeEditDraft(null); }}>閉じる</button></div>
      </div></div>}
      {editing && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="商品リストの項目を編集"><div className="card inventory-comment-panel">
        <h3>{fieldLabels[editing.field]}を編集</h3>
        <label className="field"><span>{fieldLabels[editing.field]}</span>
          {editing.field === 'turnover' || editing.field === 'has_sold_before' ? <select value={editing.value} onChange={e => setEditing(current => current && { ...current, value: e.target.value })}>{(editing.field === 'turnover' ? [['', '未設定'], ['高', '高'], ['中', '中'], ['低', '低']] : [['false', '無'], ['true', '有']]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            : editing.field === 'note' ? <textarea autoFocus rows={Math.min(20, Math.max(4, editing.value.split('\n').length + 1))} maxLength={500} value={editing.value} onChange={e => setEditing(current => current && { ...current, value: e.target.value })} />
            : ['product_no', 'list_price', 'payout_estimate', 'target_profit_rate', 'target_cost'].includes(editing.field) ? <NumberInput autoFocus comma={['list_price', 'payout_estimate', 'target_cost'].includes(editing.field)} min={editing.field === 'product_no' ? 1 : 0} max={editing.field === 'target_profit_rate' ? 99 : undefined} value={editing.value} onChange={e => setEditing(current => current && { ...current, value: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveEdit(); }} />
            : <input autoFocus type="text" value={editing.value} onChange={e => setEditing(current => current && { ...current, value: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveEdit(); }} />}
        </label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="toolbar save-close-actions"><button className="btn primary" disabled={busy} onClick={() => void saveEdit()}>保存</button><button className="btn" disabled={busy} onClick={() => setEditing(null)}>閉じる</button></div>
      </div></div>}
      {optionEditing && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="通りの項目を編集"><div className="card inventory-comment-panel">
        <h3>{optionFieldLabel(optionEditing.field)}を編集</h3>
        <label className="field"><span>{optionFieldLabel(optionEditing.field)}</span>
          {optionEditing.field === 'note' ? <textarea autoFocus rows={4} maxLength={500} value={optionEditing.value} onChange={e => setOptionEditing(current => current && { ...current, value: e.target.value })} /> : optionEditing.field === 'label' ? <input autoFocus type="text" value={optionEditing.value} onChange={e => setOptionEditing(current => current && { ...current, value: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveOptionEdit(); }} />
            : <NumberInput autoFocus comma={optionEditing.field === 'list_price'} min={0} max={optionEditing.field === 'target_profit_rate' ? 99 : undefined} placeholder={optionEditing.field === 'target_profit_rate' ? '空欄＝ルール' : undefined} value={optionEditing.value} onChange={e => setOptionEditing(current => current && { ...current, value: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveOptionEdit(); }} />}
        </label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="toolbar save-close-actions"><button className="btn primary" disabled={busy} onClick={() => void saveOptionEdit()}>保存</button><button className="btn" disabled={busy} onClick={() => setOptionEditing(null)}>閉じる</button></div>
      </div></div>}
      {historyProduct && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="過去の販売履歴">
        <div className="card inventory-comment-panel product-history-panel">
          <h3>過去の販売履歴</h3>
          <p className="sub">{historyProduct.product_no ? '品番 ' + historyProduct.product_no + ' ・ ' : ''}{historyProduct.model_no || historyProduct.asin}</p>
          {historyLoading&&<p role="status">読み込み中…</p>}{historyError&&<p className="error" role="alert">{historyError}</p>}
          <div className="scroll"><table className="products-table">
            <thead><tr><th>販売日</th><th>SKU</th><th>販売先</th><th className="num">販売価格</th><th className="num">振込金額</th></tr></thead>
            <tbody>{(!historyLoading&&!historyError?salesByProduct[historyProduct.id] ?? []:[]).map(sale => <tr key={sale.id}>
              <td>{sale.sold_on}</td><td>{sale.sku}</td><td><ColoredLabel value={sale.sales_channel ?? '—'} /></td>
              <td className="num">{yen(sale.sold_price)}</td><td className="num">{yen(sale.payout_amount)}</td>
            </tr>)}</tbody>
          </table></div>
          <div className="toolbar"><button className="btn" onClick={() => setHistoryProduct(null)}>閉じる</button></div>
        </div>
      </div>}
    </>
  );
}
