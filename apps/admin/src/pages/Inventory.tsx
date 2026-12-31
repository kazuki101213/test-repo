import { SALES_DESTINATIONS, PURCHASE_SOURCES, accountLabelFor, marketplaceSelectOptions, purchaseSourceFields, salesDestinationFields, salesChannelLabel, siteDisplayName } from '@bussan/shared';
import InventoryOverview from '../components/InventoryOverview';
import {usePurchaseSync} from '../hooks/usePurchaseSync';
import { staffDisplayName, deliveryStaffOptions, inventoryPurchaserOptions, ownPurchaserOptions, purchaserChoices, inventorySiteStyle } from '@bussan/shared';
import {useInventoryPage} from '../hooks/useInventoryPage';
import { usePurchaseDrafts } from '../hooks/usePurchaseDrafts';
import { useDraftPlace, type DraftPlace } from '../hooks/useDraftPlace';
import ColoredSelect from '../components/ColoredSelect';
import DateInput from '../components/DateInput';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CONDITIONS, STATUSES, yen, matchesInventoryFilters, inventoryStatusText, accessoryKindOf } from '@bussan/shared';
import type { ItemStatus, PurchaseDraft, Staff, InventoryFilters } from '@bussan/shared';
import { WORK_STREAM_LABELS } from '@bussan/shared';

import type { InventoryEdit, InventoryItem } from '../api';
import { deleteInventoryItem, dismissPurchaseDraft, fetchCards, fetchInventoryItem, fetchInventoryPaymentCard, fetchInventoryReturnReason, fetchPurchaseDrafts, fetchPurchaseDraftFillStaff, fetchStaff, updatePurchaseDraftDeliverer, updatePurchaseDraftPurchaser, updateInventoryField, updateInventoryItem, updateInventoryStatus } from '../api';
import type { InventoryField } from '../api';
import NewPurchase from './NewPurchase';
import AmazonSalesSync from '../components/AmazonSalesSync';
import { productCount, productSerial } from '../inventory';
import { AMAZON_PRICE_REVISION_FILTERS, filterInventoryColumns, inventoryColumns, isColumnFilterActive, type ColumnFilters } from '../inventoryFilters';
import InventoryStateFilter from '../components/InventoryStateFilter';
import InventoryColumnFilter from '../components/InventoryColumnFilter';
import { fetchAccessoryUsage, reassignAccessoryUsage, type AccessoryUsageContext } from '@bussan/shared';
import { inventorySearchFields, type InventorySearchField } from '../inventorySearch';
import { SearchJumpNav, appFit, findScrollBox, useSearchJump } from '../hooks/useSearchJump';
import NumberInput from '../../../delivery/src/components/NumberInput';
// 画面を縮めて表示しているとき（@bussan/shared/appFit）の縮小率。測った位置を CSS の px に直すときに割る。
const appFitScale = (): number => Number(globalThis.document?.documentElement?.style?.getPropertyValue?.('--app-fit')) || 1;

type EditOption = { value: string; label: string; disabled?: boolean };

// 2026-12-08 ユーザー指示「仕入れリスト、納品担当者、記載して。仕入れ先の左」：お届け先から決まった納品担当者を表示する。
function draftDelivererName(draft: PurchaseDraft, staff: Staff[]): string {
  if (!draft.deliverer_id) return '未設定';
  const person = staff.find(s => s.id === draft.deliverer_id);
  return person ? staffDisplayName(person) : '—';
}

function deliveryAssignmentOptions(staff: Staff[], item: InventoryItem): EditOption[] {
  const options: EditOption[] = deliveryStaffOptions(staff, 'assignee')
    .map(person => ({ value: person.id, label: staffDisplayName(person) }));
  if (item.deliverer_id && !options.some(option => option.value === item.deliverer_id)) {
    options.unshift({ value: item.deliverer_id, label: staffDisplayName(item.deliverer_name) || '現在の納品担当者', disabled: true });
  }
  return options;
}

function inventoryError(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === 'object') {
    const error = cause as { message?: unknown; details?: unknown; hint?: unknown };
    const parts = [error.message, error.details, error.hint].filter((part): part is string => typeof part === 'string' && !!part);
    if (parts.length) return parts.join(' ');
  }
  return '保存できませんでした。';
}

export default function Inventory({ me, saleItemId, onCountChange }: { me: Staff; saleItemId?: string | null; onCountChange?: (label: string) => void }) {

  const [staff, setStaff] = useState<Staff[]>([]);
  const [queryField, setQueryField] = useState<InventorySearchField>('serial');
  const [query, setQuery] = useState('');
  const [copiedDraft, setCopiedDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!saleItemId) return;
    let active = true;
    void fetchInventoryItem(saleItemId).then(item => {
      if (active) {
        setQueryField('sku');
        setQuery(item.sku);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [saleItemId]);
  const [inventoryFilters, setInventoryFilters] = useState<InventoryFilters>({});
  const [purchaserIds, setPurchaserIds] = useState<string[]>([]);
  // 「Amazon価格改定」で一緒に入れた、辞めた人の選択肢（ふだんの選択肢には出ない）。チェックが見えて外せるように並べる。
  const [extraPurchasers, setExtraPurchasers] = useState<{ id: string; name: string }[]>([]);
  const [assigneeFilterIds, setAssigneeFilterIds] = useState<string[]>([]);
  const [purchasedFrom, setPurchasedFrom] = useState('');
  const [purchasedTo, setPurchasedTo] = useState('');
  const [columnFilters, setColumnFilters] = useState<ColumnFilters>({});
  const [openColumn, setOpenColumn] = useState<{ field: string; anchor: HTMLElement } | null>(null);
  const closeColumn = useCallback(() => setOpenColumn(null), []);
  const activeColumnCount=Object.values(columnFilters).filter(isColumnFilterActive).length;
  // 2026-12-06 ユーザー指示：検索しても一覧は絞り込まず、前後も全部並べたまま、当たった商品が一番上に来るところまでスクロールする。
  // 当たりは本体・付属品どちらにも色を付ける。全部を一度に読むと時間切れになるため、データベースから当たりの前後だけ（窓）を読む（jump）。
  const searching=query.trim()!=='';
  const allRows=!!openColumn||activeColumnCount>0;
  const inventory=useInventoryPage<InventoryItem>('management',`${me.id}|${me.role}`,{queryField,query,from:purchasedFrom,to:purchasedTo,states:inventoryFilters,purchaserIds,delivererIds:assigneeFilterIds,...(searching?{jump:true}:{})},allRows);
  const items=inventory.rows,count=inventory.total,loading=inventory.loading;
  const viewItems=useMemo(()=>filterInventoryColumns(items.filter(item=>matchesInventoryFilters(item,inventoryFilters)),columnFilters),[items,columnFilters,inventoryFilters]);
  // ▲▼で移るのはグループ（本体と付属品のまとまり）ごとの最初の当たり。色は当たった行すべて（当たった本体の付属品も含む）。
  const serverHits=inventory.hits;
  const {stopIds,stopSet,markSet,rankOf}=useMemo(()=>{
    const stops:string[]=[];const ranks=new Map<string,number>();const seen=new Set<number>();
    for(const hit of serverHits??[]){ranks.set(hit.id,hit.rank);if(!seen.has(hit.rank)){seen.add(hit.rank);stops.push(hit.id);}}
    return {stopIds:stops,stopSet:serverHits?new Set(stops):null,markSet:serverHits?new Set(serverHits.map(hit=>hit.id)):null,rankOf:ranks};
  },[serverHits]);
  const jump=useSearchJump(stopIds,searching?stopSet:null,`${queryField}|${query.trim()}`,'data-item-id',searching?markSet:null);
  const jumpRank=jump.currentId?rankOf.get(jump.currentId):undefined;
  // 今の当たりが読んだ窓の外なら、窓を広げるか移す。
  // ▲▼を続けて押したときに読み込みを重ねない（2026-12-06 本番確認で、連打すると読み込みが重なり時間切れになった）。押し終えてから0.6秒後に1回だけ読む。
  useEffect(()=>{
    if(!searching||jumpRank===undefined||!inventory.hasPage)return;
    const timer=setTimeout(()=>inventory.jumpTo(jumpRank),600);
    return()=>clearTimeout(timer);
  },[searching,jumpRank,inventory.hasPage,inventory.offset]);
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  // スマホ：検索・期間・フィルター・全て解除は右端のボタンから下に出す画面にまとめる（2026-12-02）
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 2026-12-03 ユーザー指示：スマホ版（幅760px以下、mobileApp.css と同じ）だけ、仕入れリストは最初から開いておく。
  const [draftsOpen, setDraftsOpen] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 760px)').matches);
  // 仕入れリストの「反映」で開いた商品。手入力の「在庫登録」（purchaseOpen）とは別の枠に出す。
  const [selectedPurchaseDraft, setSelectedPurchaseDraft] = useState<PurchaseDraft | null>(null);
  const selectedDraftId = selectedPurchaseDraft?.id;
  const purchaseShown = purchaseOpen || !!selectedPurchaseDraft;
  const purchasePanel = useRef<HTMLElement>(null);
  const draftPanel = useRef<HTMLElement>(null);
  useEffect(() => {
    const panel = draftPanel.current ?? purchasePanel.current;
    if (!panel) return;
    let frame = 0;
    const fit = () => {
      panel.style.setProperty('--purchase-panel-top', `${Math.ceil(Math.max(16, panel.getBoundingClientRect().top / appFitScale()))}px`);
    };
    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    fit();
    window.addEventListener('resize', scheduleFit);
    window.addEventListener('scroll', scheduleFit, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', scheduleFit);
      window.removeEventListener('scroll', scheduleFit);
    };
  }, [purchaseOpen, selectedDraftId]);
  const { rows: purchaseDrafts, setRows: setPurchaseDrafts, loading: draftsLoading, error: draftError, setError: setDraftError, updated: draftsUpdated, refresh: loadPurchaseDrafts } = usePurchaseDrafts(fetchPurchaseDrafts, draftsOpen);
  const purchaseSync = usePurchaseSync(loadPurchaseDrafts, me.role === 'admin');
  const [dismissingDraft, setDismissingDraft] = useState<string | null>(null);
  const [savingDeliverer, setSavingDeliverer] = useState<string | null>(null);
  const [savingPurchaser, setSavingPurchaser] = useState<string | null>(null);
  const [fillStaffIds, setFillStaffIds] = useState<string[]>([]);
  useEffect(() => { if (me.role === 'admin') fetchPurchaseDraftFillStaff().then(setFillStaffIds).catch(cause => setDraftError('住所入力の担当者を読み込めませんでした: ' + (cause instanceof Error ? cause.message : String((cause as { message?: string })?.message ?? cause)))); }, [me.role]);
  const [editFor, setEditFor] = useState<{ item: InventoryItem; field: InventoryField } | null>(null);
  const [fullEditFor, setFullEditFor] = useState<InventoryItem | null>(null);
  const [expandedComment, setExpandedComment] = useState<{ sku: string; label: string; text: string } | null>(null);
  const [openPhotosFor, setOpenPhotosFor] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(80);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  const load=async()=>{await inventory.refresh();};
  // 2026-12-29 ユーザー指示「仕入れリストの反映をした時に…上に行かないようにしてほしい」：反映・登録・閉じるで見ていた位置を動かさない。
  const draftPlace = useDraftPlace();
  const openedPlace = useRef<DraftPlace | null>(null);
  const [registeredCount, setRegisteredCount] = useState(0);
  function openDraft(draft: PurchaseDraft) {
    openedPlace.current = draftPlace.capture(draft.id);
    draftPlace.hold(openedPlace.current);
    setSelectedPurchaseDraft(draft);
  }
  function closeDraft() {
    // 幅1279px以下では一覧の上に重ねて出すので、開いたときの位置に戻す。横に並べる幅では、今見ている位置のまま閉じる。
    const overlaid = !!draftPanel.current && getComputedStyle(draftPanel.current).position === 'fixed';
    draftPlace.hold(overlaid ? openedPlace.current : draftPlace.capture(selectedDraftId));
    setSelectedPurchaseDraft(null);
    if (!overlaid) setPurchaseOpen(false);
  }
  useEffect(() => { fetchStaff().then(setStaff).catch(() => undefined); }, []);
  useEffect(() => { setVisibleCount(80); }, [queryField, query, purchasedFrom, purchasedTo, inventoryFilters, columnFilters, purchaserIds, assigneeFilterIds]);
  // 検索中（窓で読むとき）は読んだ分を全部並べる。全部を読むとき（項目フィルター）は、当たりの位置まで並べる。
  const windowed=searching&&!allRows;
  const currentPosition=jump.currentId?viewItems.findIndex(item=>item.id===jump.currentId):-1;
  useEffect(() => {
    if (currentPosition >= 0) setVisibleCount(current => Math.max(current, currentPosition + 80));
  }, [currentPosition]);
  const shownCount=windowed?viewItems.length:visibleCount;
  // 上へ前の商品を読み足したとき、見ていた行の位置を動かさない。
  const anchorRef=useRef<{id:string;top:number;offset:number}|null>(null);
  const loadEarlierRef=useRef<HTMLDivElement>(null);
  const loadEarlier=useCallback(()=>{
    const rows=Array.from(document.querySelectorAll<HTMLElement>('.approved-inventory-row[data-item-id]'));
    const first=rows[0];const box=first?findScrollBox(first):null;
    const boxTop=box?box.getBoundingClientRect().top:0;
    const visible=rows.find(row=>row.getBoundingClientRect().bottom>boxTop)??first;
    anchorRef.current=visible?{id:visible.dataset.itemId??'',top:visible.getBoundingClientRect().top,offset:inventory.offset}:null;
    inventory.loadEarlier();
  },[inventory]);
  useLayoutEffect(()=>{
    // 窓の先頭が変わった（前の商品が届いた）ときだけ直す。
    const anchor=anchorRef.current;if(!anchor||anchor.offset===inventory.offset)return;
    anchorRef.current=null;
    const row=document.querySelector<HTMLElement>(`.approved-inventory-row[data-item-id="${CSS.escape(anchor.id)}"]`);
    if(!row)return;
    const moved=row.getBoundingClientRect().top-anchor.top;
    const box=findScrollBox(row);
    if(Math.abs(moved)>=1){if(box)box.scrollTop+=moved/appFit();else globalThis.window.scrollBy(0,moved);}
  },[items,inventory.offset]);
  // 当たりへ動かし終えてから、一番上まで来たら前の商品を自動で読み足す。
  useEffect(() => {
    const el = loadEarlierRef.current;
    if (!el || !windowed || !inventory.earlier || !jump.settled || loading) return;
    const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) loadEarlier(); }, { rootMargin: '200px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [windowed, inventory.earlier, jump.settled, loading, loadEarlier]);
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= viewItems.length) return;
    const observer = new IntersectionObserver(entries => {
      if (entries[0]?.isIntersecting) setVisibleCount(current => Math.min(current + 80, viewItems.length));
    }, { rootMargin: '400px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewItems.length, visibleCount]);

  // 2026-12-09 ユーザー指示：ヤフオクの仕入れリストで納品担当者を変えたら、住所が入る取引画面のURLを商品名の横に出す。
  // URLには住所を入れず、仕入れリストのIDだけを付ける（拡張機能が開いた画面で住所を入れる。「確認する」は人が押す）。
  async function changeDraftDeliverer(id: string, delivererId: string | null) {
    if (savingDeliverer) return;
    setSavingDeliverer(id); setDraftError(null);
    try {
      await updatePurchaseDraftDeliverer(id, delivererId);
      setPurchaseDrafts(rows => rows.map(row => row.id === id ? { ...row, deliverer_id: delivererId } : row));
      // 2026-12-12 ユーザー指示：一覧で選んだ納品担当者を、開いている商品登録にもすぐ入れる。
      setSelectedPurchaseDraft(current => current && current.id === id ? { ...current, deliverer_id: delivererId } : current);
    } catch (cause) { setDraftError(cause instanceof Error ? cause.message : cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)); }
    finally { setSavingDeliverer(null); }
  }

  // 2026-12-19 ユーザー指示：仕入担当者も仕入れリストで選べるようにし、在庫登録の画面に引き継ぐ。
  async function changeDraftPurchaser(id: string, purchaserId: string | null) {
    if (savingPurchaser) return;
    setSavingPurchaser(id); setDraftError(null);
    try {
      const changed = await updatePurchaseDraftPurchaser(id, purchaserId);
      setPurchaseDrafts(rows => rows.map(row => row.id === id ? { ...row, ...changed } : row));
      setSelectedPurchaseDraft(current => current && current.id === id ? { ...current, ...changed } : current);
    } catch (cause) { setDraftError(cause instanceof Error ? cause.message : cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)); }
    finally { setSavingPurchaser(null); }
  }

  function draftFillLink(draft: PurchaseDraft) {
    if (draft.marketplace !== 'ヤフオク' || !draft.marketplace_item_id) return null;
    if (savingDeliverer === draft.id) return <span className="purchase-draft-fill purchase-draft-fill-wait">保存中…</span>;
    if (!draft.deliverer_id || !fillStaffIds.includes(draft.deliverer_id)) return null;
    const href = `https://contact.auctions.yahoo.co.jp/trade/top?aid=${encodeURIComponent(draft.marketplace_item_id)}#bussan-fill=${draft.id}`;
    // 2026-12-11：落札したYahoo! JAPAN IDでログインしたChromeで開かないと「取引ナビにアクセスできません」になる。アカウント名はマウスを乗せたときの説明にだけ出す（リンクの文字からはユーザー指示で削除）。
    const account = draft.account_label?.trim() || 'ヤフオク';
    // 2026-12-11 ユーザー指示：管理アプリはChrome1で開いているので、Chrome2・3のアカウントで落札したときに開けるよう、リンクをコピーするボタンを隣に置く。
    return <>
      <a className="purchase-draft-fill purchase-draft-fill-ok" href={href} target="_blank" rel="noreferrer" title={`${account}のIDでログインしているChromeで開いてください（別のIDだと「取引ナビにアクセスできません」になります）。購入手続きの画面を開き、納品担当者の住所を入れます。「確認する」はご自身で押してください。`}>取引画面（住所入力済み）↗</a>
      <button type="button" className="purchase-draft-fill purchase-draft-fill-copy" title={`リンクをコピーします。${account}のIDでログインしているChromeのアドレス欄に貼り付けて開いてください。`} aria-label={copiedDraft === draft.id ? 'コピーしました' : 'リンクをコピー'} onClick={() => void copyFillLink(draft.id, href)}>
        {/* 2026-12-11 ユーザー指示「リンクをコピーではなくてアイコンで」。押したあとは2秒だけ ✓ */}
        {copiedDraft === draft.id
          ? <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          : <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>}
      </button>
    </>;
  }

  async function copyFillLink(id: string, href: string) {
    try {
      await navigator.clipboard.writeText(href);
      setCopiedDraft(id);
      window.setTimeout(() => setCopiedDraft(current => current === id ? null : current), 2000);
    } catch { window.prompt('このリンクをコピーしてください', href); }
  }

  async function excludeDraft(id: string) {
    if (dismissingDraft) return;
    setDismissingDraft(id); setDraftError(null);
    try { await dismissPurchaseDraft(id); setPurchaseDrafts(rows => rows.filter(row => row.id !== id)); }
    catch (cause) { setDraftError(cause instanceof Error ? cause.message : cause && typeof cause === 'object' && 'message' in cause ? String(cause.message) : String(cause)); }
    finally { setDismissingDraft(null); }
  }

  function clearFilters() {
    setInventoryFilters({}); setColumnFilters({}); setOpenColumn(null); setQueryField('serial');
    setQuery(''); setPurchasedFrom(''); setPurchasedTo(''); setPurchaserIds([]); setExtraPurchasers([]); setAssigneeFilterIds([]);
  }
  // ほかの絞り込みを外してから、Amazonで出品中の在庫だけにする（2026-11-29 ユーザー指定）。
  // 仕入担当者には、ログインしている本人（と、引き継いだ辞めた人）のチェックを入れる（2026-12-31 ユーザー指示）。
  async function showAmazonPriceRevision() {
    const people = staff.length ? staff : await fetchStaff().catch(() => [me]);
    const own = ownPurchaserOptions(people, me.id), usual = inventoryPurchaserOptions(people);
    clearFilters();
    setPurchaserIds(own.map(person => person.id));
    setExtraPurchasers(own.filter(person => !usual.some(option => option.id === person.id)));
    setInventoryFilters({ sales_channel: [...AMAZON_PRICE_REVISION_FILTERS.sales_channel], status: [...AMAZON_PRICE_REVISION_FILTERS.status] });
  }
  const filterHeading = (field: string) => <button type="button" className={`inventory-column-heading${isColumnFilterActive(columnFilters[field]) ? ' active' : ''}`}
    aria-label={`${inventoryColumns[field]!.label}のフィルター`} aria-expanded={openColumn?.field === field}
    onClick={event => { const anchor = event.currentTarget; setOpenColumn(current => current?.field === field ? null : { field, anchor }); }}>
    {inventoryColumns[field]!.label}<span aria-hidden="true">{isColumnFilterActive(columnFilters[field]) ? ' ▾✓' : ' ▾'}</span>
  </button>;
  const filtersActive = activeColumnCount > 0 || query.trim() !== '' || purchasedFrom !== '' || purchasedTo !== '' || purchaserIds.length > 0 || assigneeFilterIds.length > 0
    || Object.values(inventoryFilters).some(value => Array.isArray(value) ? value.length > 0 : !!value);
  const countLabel = loading
    ? (items.length ? `${(activeColumnCount ? productCount(viewItems) : count).toLocaleString()}商品を表示・残りを読み込み中…` : '読み込み中…')
    : inventory.error && !inventory.hasPage ? '件数未取得'
    : `${(activeColumnCount ? productCount(viewItems) : count).toLocaleString()}商品`;
  useEffect(() => { onCountChange?.(countLabel); }, [countLabel, onCountChange]);
  return (
    <div className={`inventory-workspace${purchaseShown ? ' with-purchase' : ''}${fullEditFor ? ' with-full-edit' : ''}`}>
      <section className="inventory-list" aria-label="在庫">
      <div className="inventory-controls">
      <div className="inventory-registration-actions">
        <button className="btn primary" aria-expanded={purchaseShown} aria-controls="inventory-purchase-panel" onClick={() => { setFullEditFor(null); setSelectedPurchaseDraft(null); setPurchaseOpen(!purchaseShown); }}>
          在庫登録
        </button>
        {me.role === 'admin' && <AmazonSalesSync onApplied={() => void load()} />}
        {me.role === 'admin' && <button type="button" className="btn amazon-price-revision" onClick={() => void showAmazonPriceRevision()}>Amazon価格改定</button>}
        <button type="button" className="inventory-filter-toggle mobile-only" aria-label="検索・絞り込み" aria-expanded={filtersOpen} data-active={filtersActive} onClick={() => setFiltersOpen(open => !open)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>
          <span>検索・絞り込み</span>
        </button>
      </div>
      {filtersOpen && <button type="button" className="filter-sheet-backdrop mobile-only" aria-label="検索・絞り込みを閉じる" onClick={() => setFiltersOpen(false)} />}
      <div className={`toolbar inventory-toolbar${filtersOpen ? ' filters-open' : ''}`}>
        <div className="filter-sheet-head mobile-only"><strong>検索・絞り込み</strong><button type="button" className="filter-sheet-close" onClick={() => setFiltersOpen(false)}>閉じる</button></div>
        <div className="inventory-search" role="group" aria-label="在庫検索">
          <select aria-label="検索項目" value={queryField} onChange={event => { setQueryField(event.target.value as InventorySearchField); }}>
            {inventorySearchFields.map(field => <option key={field.value} value={field.value}>{field.label}</option>)}
          </select>
          <input type="search" placeholder="検索" value={query} aria-label="在庫を検索" onChange={event => setQuery(event.target.value)} />
          <SearchJumpNav active={searching} loading={loading} jump={jump} />
        </div>
        <InventoryStateFilter value={inventoryFilters} onChange={setInventoryFilters}
          purchaser={{ value: purchaserIds, options: [...inventoryPurchaserOptions(staff), ...extraPurchasers], onChange: setPurchaserIds }}
          assignee={{ value: assigneeFilterIds, options: deliveryStaffOptions(staff, 'assignee').map(person => ({ id: person.id, name: staffDisplayName(person) })), onChange: setAssigneeFilterIds }} />
        <div className="inventory-date-range" role="group" aria-label="仕入日の期間">
          <label className="inventory-date-field">
            <DateInput aria-label="仕入日・開始日" placeholder="YY-MM-DD" value={purchasedFrom} max={purchasedTo || undefined} onChange={e => setPurchasedFrom(e.target.value)} />
          </label>
          <span aria-hidden="true">〜</span>
          <label className="inventory-date-field">
            <DateInput aria-label="仕入日・終了日" placeholder="YY-MM-DD" value={purchasedTo} min={purchasedFrom || undefined} onChange={e => setPurchasedTo(e.target.value)} />
          </label>
        </div>
        <button type="button" className="btn inventory-clear-filters" onClick={clearFilters}>全て解除</button>
        <div className="inventory-count" aria-label="在庫の商品件数" aria-live="polite"><span>{countLabel}</span></div>
        {activeColumnCount > 0 && <span className="sub">項目フィルター {activeColumnCount}件</span>}

      </div>
      </div>

      {selectedPurchaseDraft && <section key={selectedPurchaseDraft.id} ref={draftPanel} className="card inventory-purchase-panel inventory-draft-panel registration-sidebar" aria-label="在庫登録（仕入れリスト）" style={{ minWidth: 0 }}>
        <div className="inventory-draft-panel-head"><button type="button" className="btn" onClick={closeDraft}>閉じる</button></div>
        <NewPurchase me={me} draft={selectedPurchaseDraft} onSaved={() => { closeDraft(); setRegisteredCount(count => count + 1); loadPurchaseDrafts(); void load(); }} />
      </section>}
      {purchaseOpen && <section ref={purchasePanel} id="inventory-purchase-panel" className="card inventory-purchase-panel registration-sidebar" aria-label="在庫登録" style={{ minWidth: 0 }}>
        <NewPurchase me={me} registeredCount={registeredCount} onSaved={() => { setPurchaseOpen(false); loadPurchaseDrafts(); void load(); }} />
      </section>}

      {fullEditFor && <InventoryFullEditDialog key={fullEditFor.id} item={fullEditFor} staff={staff} canDelete={me.role === 'admin'} onClose={() => setFullEditFor(null)} onSaved={() => { setFullEditFor(null); void load(); }} />}

      <div className="inventory-data">
      <details className="card purchase-draft-panel" open={draftsOpen} onToggle={event => setDraftsOpen(event.currentTarget.open)}>
        <summary>仕入れリスト（未反映 {purchaseDrafts.length}件）</summary>
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button type="button" className="btn" disabled={draftsLoading || purchaseSync.syncing || me.role !== 'admin'} onClick={() => void purchaseSync.startSync()}>{purchaseSync.syncing ? '同期中…' : '更新'}</button>
          <span className="sub" role="status" aria-live="polite">{purchaseSync.message || (draftsLoading ? '仕入れリストを読み込んでいます…' : draftsUpdated ? `${draftsUpdated.at} 更新しました（未反映 ${draftsUpdated.count}件）` : '')}</span>
        </div>
        {purchaseSync.error && <div className="error">{purchaseSync.error}</div>}
        {draftError && <div className="error">仕入れリストを読み込めませんでした: {draftError}</div>}
        {purchaseDrafts.length > 0 ? <div className="scroll"><table className="purchase-draft-table"><thead><tr><th>購入日</th><th>商品情報</th><th>仕入担当者</th><th>納品担当者</th><th>仕入先</th><th>購入金額</th><th>商品ID<br />追跡</th><th>販売想定価格</th><th>振込想定金額</th><th>操作</th></tr></thead><tbody>
          {purchaseDrafts.map(draft => <tr key={draft.id} data-draft-id={draft.id}><td>{draft.purchased_at || (draft.marketplace === 'ヤフオク' ? <span title={`支払い日がまだ分かりません${draft.won_on ? `（落札日 ${draft.won_on}）` : ''}。支払い画面を開くと入ります`}>—</span> : '要入力')}</td><td><a title={draft.title} href={draft.marketplace_url} target="_blank" rel="noreferrer">{Array.from(draft.title).slice(0, 20).join('')}</a>{draftFillLink(draft)}<div className="purchase-draft-product-meta">型番 {draft.model_no || '未特定'} / 品番 {draft.product_no ?? '未特定'} / ASIN {draft.asin || '未特定'}</div><div className="purchase-draft-product-meta" title="商品リストのサイズ区分（ブルーレイ・モニター・Amazonの区分）と題名で決めた作業ライン">作業ライン {accessoryKindOf(draft) ? '付属品' : draft.work_stream ? WORK_STREAM_LABELS[draft.work_stream] : '未判定'}</div>{draft.variant_reason && <div className="purchase-draft-product-meta" title="同じ型番の色違い・種類違いの選択、または題名・説明文で決まらない型番を、写真・説明文で Gemini が判定した結果">写真の判定：{draft.variant_reason}</div>}</td><td><select className="purchase-draft-deliverer" aria-label="仕入担当者" value={draft.purchaser_id ?? ''} disabled={savingPurchaser !== null} onChange={event => void changeDraftPurchaser(draft.id, event.target.value || null)}>
                <option value="">未設定</option>
                {purchaserChoices(staff.filter(person => person.is_active && (person.role === 'admin' || person.role === 'purchaser')), draft.purchaser_id).map(person => <option key={person.id} value={person.id}>{staffDisplayName(person)}</option>)}
              </select></td><td>{draft.marketplace === 'ヤフオク'
            ? <select className="purchase-draft-deliverer" aria-label="納品担当者" value={draft.deliverer_id ?? ''} disabled={savingDeliverer !== null} onChange={event => void changeDraftDeliverer(draft.id, event.target.value || null)}>
                <option value="">未設定</option>
                {draft.deliverer_id && !fillStaffIds.includes(draft.deliverer_id) && <option value={draft.deliverer_id} disabled>{draftDelivererName(draft, staff)}</option>}
                {staff.filter(person => fillStaffIds.includes(person.id)).map(person => <option key={person.id} value={person.id}>{staffDisplayName(person)}</option>)}
              </select>
            : <select className="purchase-draft-deliverer" aria-label="納品担当者" value={draft.deliverer_id ?? ''} disabled={savingDeliverer !== null} onChange={event => void changeDraftDeliverer(draft.id, event.target.value || null)}>
                <option value="">未設定</option>
                {/* 2026-12-20 ユーザー指示：住所から担当者が決まった行も、ほかの人に選び直せるようにする。 */}
                {draft.deliverer_id && !deliveryStaffOptions(staff, 'assignee').some(person => person.id === draft.deliverer_id) && <option value={draft.deliverer_id} disabled>{draftDelivererName(draft, staff)}</option>}
                {deliveryStaffOptions(staff, 'assignee').map(person => <option key={person.id} value={person.id}>{staffDisplayName(person)}</option>)}
              </select>}</td><td><span className="inventory-label" style={inventorySiteStyle(draft.marketplace)}>{draft.account_label || siteDisplayName(draft.marketplace)}</span></td><td>{draft.cost_amount == null ? '要入力' : yen(draft.cost_amount)}</td><td>{draft.marketplace_item_id}{draft.remote_status && <span className={`purchase-draft-remote purchase-draft-remote-${draft.remote_status === 'あり' ? 'yes' : draft.remote_status === 'なし' ? 'no' : draft.remote_status === '写真相違' ? 'mismatch' : 'unknown'}`} title={draft.remote_reason ? `Gemini判定の根拠：${draft.remote_reason}` : 'Gemini判定（説明文にリモコンの記載なし）'}>リモコン{draft.remote_status}</span>}{draft.tracking_no && <div className="purchase-draft-product-meta">{draft.tracking_no}</div>}</td><td>{draft.planned_price == null ? (accessoryKindOf(draft) ? '付属品' : '未特定') : yen(draft.planned_price)}</td><td>{draft.planned_payout == null ? (accessoryKindOf(draft) ? '付属品' : '未特定') : yen(draft.planned_payout)}</td><td><div className="purchase-draft-actions">
            <button type="button" className="btn primary" onClick={() => openDraft(draft)}>反映</button>
            <button type="button" className="btn" disabled={dismissingDraft !== null} onClick={() => void excludeDraft(draft.id)}>{dismissingDraft === draft.id ? '削除中…' : '削除'}</button>
          </div></td></tr>)}
        </tbody></table></div> : !draftError && !draftsLoading && <p className="sub">未反映の購入履歴はありません。</p>}
      </details>

      {inventory.error&&<div className="error" role="alert">{inventory.error} <button className="btn" type="button" onClick={()=>void inventory.refresh()}>再読み込み</button></div>}
      {loading && items.length === 0 && <div className="empty">読み込み中…</div>}
      {!loading && !inventory.error && items.length === 0 && <div className="empty">該当する商品はありません。</div>}

      {windowed && inventory.earlier && items.length > 0 && <div ref={loadEarlierRef} className="toolbar"><button className="btn" disabled={loading} onClick={loadEarlier}>前の商品を表示（あと{inventory.offset.toLocaleString()}商品）</button></div>}
      {items.length > 0 && <InventoryOverview items={viewItems.slice(0,shownCount)} canPrice={me.role==='admin'} heading={filterHeading} rowClass={searching?jump.hitClass:undefined}
        openPhotosFor={openPhotosFor} onTogglePhotos={id=>setOpenPhotosFor(open=>open===id?null:id)}
        onEdit={(item,field)=>setEditFor({item,field})}
        onFullEdit={item=>{setPurchaseOpen(false);setSelectedPurchaseDraft(null);setFullEditFor(item);}}
        onComment={item=>setExpandedComment({sku:item.sku,label:'納品担当者からのコメント',text:item.latest_comment??''})} />}
      {!loading && items.length > 0 && viewItems.length === 0 && <p className="empty" role="status">フィルターに一致する在庫はありません。フィルターの条件を変更するか、すべて解除してください。</p>}
      {inventory.error&&items.length>0&&<p className="error" role="alert">{inventory.error} <button type="button" className="btn" onClick={()=>void load()}>再読み込み</button></p>}
      {(shownCount<viewItems.length||inventory.more)&&<div ref={loadMoreRef} className="toolbar"><button className="btn" disabled={loading} onClick={()=>{if(shownCount<viewItems.length)setVisibleCount(current=>Math.min(current+80,viewItems.length));else {setVisibleCount(current=>current+50);inventory.loadMore();}}}>さらに表示</button></div>}
      </div>
      </section>
      {openColumn && <InventoryColumnFilter key={openColumn.field} field={openColumn.field} anchor={openColumn.anchor} items={items} current={columnFilters[openColumn.field]} onClose={closeColumn} onApply={filter => {
        setColumnFilters(current => { const next = { ...current }; if (filter && isColumnFilterActive(filter)) next[openColumn.field] = filter; else delete next[openColumn.field]; return next; });
        setOpenColumn(null);
      }} />}


      {editFor && <InventoryFieldDialog key={`${editFor.item.id}:${editFor.field}`} item={editFor.item} field={editFor.field} staff={staff} onClose={() => setEditFor(null)} onSaved={() => { setEditFor(null); void load(); }} onFullEdit={() => { setPurchaseOpen(false); setSelectedPurchaseDraft(null); setFullEditFor(editFor.item); setEditFor(null); }} />}
      {expandedComment && <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label="コメント全文"><div className="card inventory-comment-panel"><h3>{expandedComment.sku} {expandedComment.label}</h3><p>{expandedComment.text}</p><button className="btn" onClick={() => setExpandedComment(null)}>閉じる</button></div></div>}
    </div>
  );
}

const fullEditFields: (keyof InventoryEdit)[] = [
  'is_accessory','title','asin','tracking_no','purchased_at','cost_amount','planned_price','planned_payout',
  'packed_on','shipped_on','status','memo','purchaser_id','deliverer_id','marketplace',
  'condition','sales_channel','sold_on','sold_price','payout_amount','refund_amount','inventory_refund_amount',
  'amazon_refund_amount','non_amazon_refund_amount','marketplace_item_id',
];

function inventoryAccountValue(item: InventoryItem, field: 'marketplace' | 'sales_channel') {
  return field === 'marketplace'
    ? accountLabelFor(item.marketplace, item.purchase_account_label) || siteDisplayName(item.marketplace)
    : accountLabelFor(item.sales_channel, item.sales_account_label) || salesChannelLabel(item.sales_channel);
}

function InventoryFullEditDialog({ item, staff, canDelete, onClose, onSaved }: { item: InventoryItem; staff: Staff[]; canDelete: boolean; onClose: () => void; onSaved: () => void }) {
  const isAmazonReturn = item.marketplace === 'Amazon返品' || item.marketplace === '動作品Amazon返品';
  const [returnReason, setReturnReason] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (!isAmazonReturn) return;
    let active = true;
    void fetchInventoryReturnReason(item.id).then(
      reason => { if (active) setReturnReason({ id: item.id, text: reason || '記載なし' }); },
      () => { if (active) setReturnReason({ id: item.id, text: '取得できませんでした' }); }
    );
    return () => { active = false; };
  }, [item.id, isAmazonReturn]);
  const [sidebar, setSidebar] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width:1280px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const screen = window.matchMedia('(min-width:1280px)');
    const update = () => setSidebar(screen.matches);
    update(); screen.addEventListener('change', update);
    return () => screen.removeEventListener('change', update);
  }, []);
  const hasUsage = item.is_accessory && canDelete && !productSerial(item.sku,item.lot_seq).endsWith('c');
  const [usageContext,setUsageContext]=useState<AccessoryUsageContext|null>(null);
  const [usageSerial,setUsageSerial]=useState('');
  const [usageError,setUsageError]=useState('');
  const saveState=useRef({locked:false,cardId:''});
  useEffect(()=>{
    if(!hasUsage)return;
    let live=true;
    void fetchAccessoryUsage(item.id).then(context=>{if(live){setUsageContext(context);setUsageSerial(context.serial);}})
      .catch(cause=>{if(live)setUsageError(inventoryError(cause));});
    return()=>{live=false;};
  },[item.id,hasUsage]);
  const [cards, setCards] = useState<{ id: string; name: string }[]>([]);
  const [cardId, setCardId] = useState('');
  const [paymentReady, setPaymentReady] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchCards(), fetchInventoryPaymentCard(item.id)]).then(([options, currentId]) => {
      if (cancelled) return;
      // Keep an inactive payment method visible until the user explicitly changes it.
      setCards(currentId && !options.some(option => option.id === currentId)
        ? [...options, { id: currentId, name: item.card_name ?? '現在の支払い方法' }] : options);
      setCardId(currentId ?? '');
      saveState.current.cardId=currentId ?? '';
      setPaymentReady(true);
    }).catch(cause => { if (!cancelled) setPaymentError(inventoryError(cause)); });
    return () => { cancelled = true; };
  }, [item.id, item.card_name]);
  const [identity, setIdentity] = useState({ sku: item.sku, lot_seq: item.lot_seq, model_no: item.model_no, product_no: item.product_no });
  const [values, setValues] = useState<InventoryEdit>(() => ({
    is_accessory: item.is_accessory, title: item.title, asin: item.asin, tracking_no: item.tracking_no, purchased_at: item.purchased_at,
    cost_amount: item.cost_amount, planned_price: item.planned_price, planned_payout: item.planned_payout,
    packed_on: item.packed_on, shipped_on: item.shipped_on, status: item.status, memo: item.memo,
    purchaser_id: item.purchaser_id, deliverer_id: item.deliverer_id, marketplace: item.marketplace,
    condition: item.condition, sales_channel: item.sales_channel, sold_on: item.sold_on,
    sold_price: item.sold_price, payout_amount: item.payout_amount, refund_amount: item.refund_amount,
    amazon_refund_amount: item.amazon_refund_amount, non_amazon_refund_amount: item.non_amazon_refund_amount,
    inventory_refund_amount: item.inventory_refund_amount,
    marketplace_item_id: item.marketplace_item_id,
  }));
  const [purchaseSource, setPurchaseSource] = useState(() => inventoryAccountValue(item, 'marketplace'));
  const [salesDestination, setSalesDestination] = useState(() => inventoryAccountValue(item, 'sales_channel'));
  const purchaseChanged = purchaseSource !== inventoryAccountValue(item, 'marketplace');
  const salesChanged = salesDestination !== inventoryAccountValue(item, 'sales_channel');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dateFields = new Set<keyof InventoryEdit>(['purchased_at','packed_on','shipped_on','sold_on']);
  const numberFields = new Set<keyof InventoryEdit>(['cost_amount','planned_price','planned_payout','sold_price','payout_amount','refund_amount','inventory_refund_amount','amazon_refund_amount','non_amazon_refund_amount']);
  function optionsFor(field: keyof InventoryEdit): EditOption[] | null {
    if (field === 'is_accessory') return [{ value: 'false', label: '本体' }, { value: 'true', label: '付属品' }];
    if (field === 'status') return STATUSES.map(value => ({ value, label: inventoryStatusText(value) }));
    if (field === 'marketplace') return marketplaceSelectOptions(PURCHASE_SOURCES, purchaseSource).map(value => ({ value, label: value }));
    if (field === 'sales_channel') return marketplaceSelectOptions(SALES_DESTINATIONS, salesDestination).map(value => ({ value, label: value }));
    if (field === 'condition') return CONDITIONS.map(value => ({ value, label: value }));
    if (field === 'purchaser_id') return purchaserChoices(staff, item.purchaser_id).map(person => ({ value: person.id, label: staffDisplayName(person) }));
    if (field === 'deliverer_id') return deliveryAssignmentOptions(staff, item);
    return null;
  }
  function set(field: keyof InventoryEdit, text: string) {
    if (field === 'marketplace') return setPurchaseSource(text);
    if (field === 'sales_channel') return setSalesDestination(text);
    const value = field === 'is_accessory' ? text === 'true' : text === '' ? null : numberFields.has(field) ? Number(text) : text;
    setValues(current => ({ ...current, [field]: value }) as InventoryEdit);
  }
  async function save() {
    if (!paymentReady || saveState.current.locked) return;
    saveState.current.locked=true;
    setBusy(true); setError('');
    try {
      const nextUsage=usageSerial.normalize('NFKC').trim().toLowerCase();
      const usageChanged=!!usageContext&&nextUsage!==usageContext.serial;
      if(usageChanged&&(!/^[1-9][0-9]*[a-z]*$/.test(nextUsage)||nextUsage.length>32))throw new Error('利用記録に使用先の通番号を入力してください。');
      const otherChanged=purchaseChanged||salesChanged||Object.entries(values).some(([field,value])=>value!==item[field as keyof InventoryEdit])
        ||cardId!==saveState.current.cardId||identity.lot_seq!==item.lot_seq||identity.sku!==item.sku
        ||identity.product_no!==item.product_no||identity.model_no!==item.model_no;
      // A usage-only save must not write the old parent's shared fields back
      // after the transfer. Other explicitly edited fields follow the normal save.
      if(!usageChanged||otherChanged){
      let current = item;
      if (identity.lot_seq !== item.lot_seq) {
        await updateInventoryField(current, 'lot_seq', String(identity.lot_seq));
        current = await fetchInventoryItem(item.id);
      }
      if (identity.sku !== item.sku) {
        await updateInventoryField(current, 'sku', identity.sku);
        current = await fetchInventoryItem(item.id);
      }
      await updateInventoryItem(current, {
        ...values, card_id: cardId || null,
        ...(purchaseChanged ? purchaseSourceFields(purchaseSource) : {}),
        ...(salesChanged ? salesDestinationFields(salesDestination) : {}),
      });
      if (values.asin !== item.asin && (identity.product_no !== item.product_no || identity.model_no !== item.model_no)) {
        current = await fetchInventoryItem(item.id);
      }
      if (identity.product_no !== item.product_no) await updateInventoryField(current, 'product_no', String(identity.product_no ?? ''));
      if (identity.model_no !== item.model_no) await updateInventoryField(current, 'model_no', String(identity.model_no ?? ''));
      }
      if(usageChanged&&usageContext){
        const context=otherChanged?await fetchAccessoryUsage(item.id):usageContext;
        await reassignAccessoryUsage(item.id,nextUsage,context.revision);
      }
      onSaved();
    }
    catch (cause) { setError(inventoryError(cause)); setBusy(false); }
    finally {saveState.current.locked=false;}
  }
  async function remove() {
    const confirmed = window.confirm(`「${item.sku}」を在庫から削除しますか？削除した商品情報は元に戻せません。`);
    if (!confirmed) return;
    setBusy(true); setError('');
    try { await deleteInventoryItem(item); onSaved(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '削除できませんでした。'); setBusy(false); }
  }
  return <div className="inventory-edit-overlay inventory-full-edit-container" role={sidebar ? 'region' : 'dialog'} aria-modal={sidebar ? undefined : true} aria-label="商品情報編集">
    <div className="card inventory-full-edit-panel"><h3>商品情報編集</h3><p className="sku">{item.sku}</p>
      {isAmazonReturn && <p className="sub"><strong>返品理由</strong>　{returnReason?.id === item.id ? returnReason.text : '読み込み中…'}</p>}
      <div className="grid cols2 inventory-full-edit-fields">
        <label className="field"><span>通番号</span><NumberInput min={1} step={1} value={identity.lot_seq} onChange={event => setIdentity(current => ({ ...current, lot_seq: Number(event.target.value) }))} /></label>
        <label className="field"><span>SKU</span><input type="text" value={identity.sku} onChange={event => setIdentity(current => ({ ...current, sku: event.target.value }))} /></label>
        {hasUsage&&<label className="field"><span>利用記録</span><input type="text" maxLength={32} value={usageSerial} disabled={!usageContext||busy} onChange={event=>setUsageSerial(event.target.value)}/></label>}
        <label className="field"><span>品番</span><NumberInput min={1} step={1} value={identity.product_no ?? ''} onChange={event => setIdentity(current => ({ ...current, product_no: event.target.value ? Number(event.target.value) : null }))} /></label>
        <label className="field"><span>型番</span><input type="text" value={identity.model_no ?? ''} onChange={event => setIdentity(current => ({ ...current, model_no: event.target.value || null }))} /></label>
        <label className="field"><span>支払い方法</span><select value={cardId} disabled={!paymentReady || busy} onChange={event => setCardId(event.target.value)}>
          <option value="">{paymentReady ? '未設定' : '読み込み中…'}</option>
          {cards.map(card => <option key={card.id} value={card.id}>{card.name}</option>)}
        </select></label>
        {fullEditFields.map(field => {
        const options = optionsFor(field), current = values[field] ?? '';
        return <label className={`field${field === 'memo' ? ' inventory-full-edit-memo' : ''}`} key={field}><span>{fieldLabels[field]}</span>
          {options ? <ColoredSelect value={field === 'sales_channel' ? salesDestination : field === 'marketplace' ? purchaseSource : String(current)} onChange={event => set(field, event.target.value)}>{!['status', 'marketplace'].includes(field) && <option value="">未設定</option>}{options.map(option => <option key={option.value} value={option.value} disabled={option.disabled} hidden={option.disabled}>{option.label}</option>)}</ColoredSelect>
            : field === 'memo' ? <textarea value={String(current)} onChange={event => set(field, event.target.value)} />
            : dateFields.has(field)
              ? <DateInput value={String(current)} onChange={event => set(field, event.target.value)} />
              : numberFields.has(field) ? <NumberInput comma min={field !== 'amazon_refund_amount' ? 0 : undefined} step={1} value={String(current)} onChange={event => set(field, event.target.value)} />
              : <input type="text" value={String(current)} onChange={event => set(field, event.target.value)} />}
        </label>;
      })}</div>
      {error && <div className="error" role="alert">{error}</div>}
      {usageError&&<div className="error" role="alert">利用記録を読み込めませんでした。{usageError}</div>}
      {paymentError && <div className="error" role="alert">支払い方法を読み込めませんでした。画面を開き直してください。{paymentError}</div>}
      <div className="toolbar inventory-edit-actions"><button className="btn primary" disabled={busy || !paymentReady} onClick={() => void save()}>保存</button><button className="btn" disabled={busy} onClick={onClose}>閉じる</button>{canDelete && <button className="btn" disabled={busy} onClick={() => void remove()} style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>削除</button>}</div>
    </div>
  </div>;
}

const fieldLabels: Record<InventoryField, string> = {
  is_accessory: '登録区分',
  title: '商品名', asin: 'ASIN', tracking_no: '追跡番号', purchased_at: '仕入日',
  cost_amount: '仕入金額', planned_price: '販売想定価格', planned_payout: '振込想定金額',
  packed_on: '作業完了日', shipped_on: '出荷日', status: '販売状態', memo: '仕入担当者からのコメント',
  purchaser_id: '仕入担当者', deliverer_id: '納品担当者', marketplace: '仕入先',
  condition: '商品状態', sales_channel: '販売先', sold_on: '販売日',
  sold_price: '販売価格', payout_amount: '振込金額', amazon_refund_amount: 'Amazon返金額',
  non_amazon_refund_amount: 'Amazon以外からの補填', product_no: '品番', model_no: '型番',
  lot_seq: '通番号', sku: 'SKU', marketplace_item_id: '商品ID', refund_amount: '返金合計', inventory_refund_amount: '在庫の払い戻し',
};

function InventoryFieldDialog({ item, field, staff, onClose, onSaved, onFullEdit }: { item: InventoryItem; field: InventoryField; staff: Staff[]; onClose: () => void; onSaved: () => void; onFullEdit: () => void }) {
  const initial = field === 'sales_channel' || field === 'marketplace' ? inventoryAccountValue(item, field) : item[field] ?? '';
  const [value, setValue] = useState(String(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sale, setSale] = useState({ date: '', price: '', payout: '' });
  const saving = useRef(false);
  const recordingSale = field === 'status' && value === '販売済' && item.status !== '販売済';
  const changingRecordedSale = field === 'status' && value !== initial && value !== '販売済' && !!item.sold_on;
  const canSave = !busy && !changingRecordedSale && (!['status', 'marketplace', 'sales_channel'].includes(field) || value !== initial)
    && (!recordingSale || (!!sale.date && !!sale.price));
  const dateFields = new Set<InventoryField>(['purchased_at', 'packed_on', 'shipped_on', 'sold_on']);
  const numberFields = new Set<InventoryField>(['lot_seq', 'product_no', 'cost_amount', 'planned_price', 'planned_payout', 'sold_price', 'payout_amount', 'refund_amount', 'inventory_refund_amount', 'amazon_refund_amount', 'non_amazon_refund_amount']);
  const options: EditOption[] | null = field === 'status' ? STATUSES.map(v => ({ value: v, label: inventoryStatusText(v) }))
    : field === 'is_accessory' ? [{ value: 'false', label: '本体' }, { value: 'true', label: '付属品' }]
    : field === 'marketplace' ? marketplaceSelectOptions(PURCHASE_SOURCES, String(initial)).map(v => ({ value: v, label: v }))
    : field === 'sales_channel' ? marketplaceSelectOptions(SALES_DESTINATIONS, String(initial)).map(v => ({ value: v, label: v }))
    : field === 'condition' ? CONDITIONS.map(v => ({ value: v, label: v }))
    : field === 'purchaser_id' ? purchaserChoices(staff, item.purchaser_id).map(s => ({ value: s.id, label: staffDisplayName(s) }))
    : field === 'deliverer_id' ? deliveryAssignmentOptions(staff, item) : null;
  async function save() {
    if (!canSave || saving.current) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
      if (field === 'status') await updateInventoryStatus(item, value as ItemStatus, sale);
      else await updateInventoryField(item, field, value);
      onSaved();
    }
    catch (cause) { setError(inventoryError(cause)); setBusy(false); }
    finally { saving.current = false; }
  }
  return <div className="inventory-edit-overlay" role="dialog" aria-modal="true" aria-label={`${fieldLabels[field]}を編集`}>
    <div className="card inventory-comment-panel">
      <h3>{fieldLabels[field]}を編集</h3><p className="sku">{item.lot_seq} / {item.sku}</p>
      <label className="field"><span>{fieldLabels[field]}</span>
        {options ? <ColoredSelect value={value} autoFocus={field === 'status'} disabled={busy} onChange={e => setValue(e.target.value)}>{!['status', 'marketplace'].includes(field) && <option value="">未設定</option>}{options.map(option => <option key={option.value} value={option.value} disabled={option.disabled} hidden={option.disabled}>{option.label}</option>)}</ColoredSelect>
          : field === 'memo' ? <textarea value={value} onChange={e => setValue(e.target.value)} />
            : dateFields.has(field)
              ? <DateInput autoFocus value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }} />
              : numberFields.has(field) ? <NumberInput autoFocus comma={field !== 'lot_seq' && field !== 'product_no'} min={field === 'lot_seq' || field === 'product_no' ? 1 : field !== 'amazon_refund_amount' ? 0 : undefined} step={1} value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }} />
              : <input autoFocus type="text" value={value} onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }} />}
      </label>
      {recordingSale && <>
        <label className="field"><span>販売日</span><DateInput value={sale.date} disabled={busy} onChange={e => setSale({ ...sale, date: e.target.value })} /></label>
        <label className="field"><span>販売価格</span><NumberInput comma min={0} step={1} value={sale.price} disabled={busy} onChange={e => setSale({ ...sale, price: e.target.value })} /></label>
        <label className="field"><span>振込金額（任意）</span><NumberInput comma min={0} step={1} value={sale.payout} disabled={busy} onChange={e => setSale({ ...sale, payout: e.target.value })} /></label>
      </>}
      {changingRecordedSale && <p className="muted">販売日と販売価格が登録されています。商品情報編集で販売記録と販売状態を一緒に変更してください。</p>}
      {field === 'planned_price' && !item.is_accessory && <p className="muted">{item.asin ? '振込想定金額も、この価格に合わせて自動で計算し直します。' : 'ASINがないため、振込想定金額は自動で変わりません。'}</p>}
      {field === 'is_accessory' && value === 'true' && !item.is_accessory && <p className="muted">付属品に変更すると、販売価格と振込金額は自動で空欄になります。</p>}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="toolbar inventory-edit-actions">
        {changingRecordedSale
          ? <button className="btn primary" onClick={onFullEdit}>商品情報編集</button>
          : <button className="btn primary" disabled={!canSave} onClick={() => void save()}>保存</button>}
        <button className="btn" disabled={busy} onClick={onClose}>閉じる</button>
      </div>
    </div>
  </div>;
}
