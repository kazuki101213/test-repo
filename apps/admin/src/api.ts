import { askulExpenseBatchSize, catalogProductCategory, staffDisplayName, type AskulExpenseInput } from '@bussan/shared';
import {sessionRead} from '@bussan/shared';
import { purchaseItemUrl } from './purchaseUrl';
import { getSupabase, STATUSES, inventoryStatusText, usageRecordText, purchaseSourceFields, salesDestinationFields } from '@bussan/shared';
import { matchesInventorySearch, type InventorySearchField } from './inventorySearch';
import type { SaleRow } from './sales';
import type { FbaHistoryPlan } from './fbaInboundHistory';
import { financialProductSerial, normalizeSkuReturnSuffix, productCount, productSerial, readAllRows } from './inventory';
import { validateExpense, type ExpenseInput, type ExpenseDraft, type ExpenseReimbursement } from './expenses';
import { materialPurchaseWindow, type BubbleWrapEstimate, type MaterialPurchase, type MaterialWorkload, type MaterialAnalysisInput, type MaterialAnalysis } from './materialPurchases';
import { PRODUCT_GENRES, PRODUCT_SHIPPING_CATEGORIES, PRODUCT_SHIPPING_SIZES, PRODUCT_TURNOVER } from './productEstimates';
import type {
  InventoryMarketplaceLabels, ItemInsert, ItemStatus, ItemView, LedgerRow,
  MonthlySummary, Product, ProductOption, PurchaseDraft, SpareAccessory, Staff, StockSummary,
} from '@bussan/shared';

export async function fetchStaff(): Promise<Staff[]> {
 return sessionRead('master:staff',30000,async()=>{
  const { data, error } = await getSupabase()
    .from('staff').select('*').eq('is_active', true).order('code');
  if (error) throw error;
  return (data ?? []) as Staff[];
 });
}

export type SpareAccessoryInput = Pick<SpareAccessory,
  'source_sku' | 'owner_staff_id' | 'owner_name' | 'purchaser_id' | 'purchased_at' | 'title' | 'manufacturer' | 'model_no' | 'asin' | 'cost_amount' |
  'marketplace' | 'marketplace_item_id' | 'tracking_no' | 'usage_note' | 'purchase_account_id'
>;
export type SpareAccessoryField = keyof Pick<SpareAccessory,
  'source_sku' | 'owner_name' | 'purchased_at' | 'title' | 'manufacturer' | 'model_no' | 'asin' | 'cost_amount' |
  'marketplace' | 'marketplace_item_id' | 'tracking_no' | 'usage_note'
>;

export async function createSpareAccessory(input: SpareAccessoryInput): Promise<void> {
  const { error } = await getSupabase().from('spare_accessories').insert({ ...input, usage_note: usageRecordText(input.usage_note) });
  if (error) throw error;
}

export async function findInventoryForSpare(serial: string): Promise<(Pick<ItemView, 'id' | 'sku' | 'title' | 'purchaser_id' | 'purchaser_name' | 'deliverer_id' | 'deliverer_name' | 'purchased_at' | 'cost_amount' | 'marketplace' | 'tracking_no' | 'asin' | 'model_no' | 'maker'> & { marketplace_item_id: string | null }) | null> {
  const match = serial.normalize('NFKC').trim().match(/^([0-9]+[a-z]*)$/i);
  if (!match) return null;
  const key = match[1]?.toUpperCase();
  if (!key) return null;
  const lot = Number(key.match(/^\d+/)?.[0]);
  if (!Number.isSafeInteger(lot)) return null;
  const { data, error } = await getSupabase().from('v_items')
    .select('id,sku,title,purchaser_id,purchaser_name,deliverer_id,deliverer_name,purchased_at,cost_amount,marketplace,tracking_no,asin,model_no,maker,lot_seq,is_accessory')
    .eq('lot_seq', lot).eq('is_accessory', false).limit(100);
  if (error) throw error;
  const row = (data ?? []).find(item => item.sku.toUpperCase().startsWith(`${key}-`) || item.sku.toUpperCase().startsWith(`${key}_`));
  if (!row) return null;
  const { data: reference, error: refError } = await getSupabase().from('items').select('marketplace_item_id').eq('id', row.id).single();
  if (refError) throw refError;
  return { ...row, marketplace_item_id: reference.marketplace_item_id } as Pick<ItemView, 'id' | 'sku' | 'title' | 'purchaser_id' | 'purchaser_name' | 'deliverer_id' | 'deliverer_name' | 'purchased_at' | 'cost_amount' | 'marketplace' | 'tracking_no' | 'asin' | 'model_no' | 'maker'> & { marketplace_item_id: string | null };
}

export type AmazonReturnSource = Pick<ItemInsert,
  'purchaser_id' | 'deliverer_id' | 'work_stream' | 'purchased_at' | 'title' | 'cost_amount' |
  'product_id' | 'asin' | 'condition' | 'planned_price' | 'planned_payout' | 'sales_channel' | 'marketplace_item_id' | 'marketplace_url'
> & { original_sku: string; sku: string; model_no: string | null; sales_account_label?: string | null };

export async function findInventoryForAmazonReturn(serial: string | number): Promise<AmazonReturnSource | null> {
  const key = String(serial).trim().toLowerCase();
  const match = key.match(/^([0-9]+[a-z]*)$/);
  if (!match) return null;
  const serialKey = match[1];
  if (!serialKey) return null;
  const lotSeq = Number(serialKey.match(/^\d+/)?.[0] ?? '');
  if (!Number.isSafeInteger(lotSeq) || lotSeq <= 0) return null;
  const { data, error } = await getSupabase().from('v_inventory_display')
    .select('id,sku,lot_seq,is_accessory,purchaser_id,deliverer_id,work_stream,purchased_at,title,cost_amount,product_id,asin,model_no,condition,planned_price,planned_payout,sales_channel')
    .eq('lot_seq', lotSeq).eq('is_accessory', false);
  if (error) throw error;
  const rows = (data ?? []) as Array<AmazonReturnSource & { id: string; lot_seq: number; is_accessory: boolean }>;
  if (!rows.length) return null;
  // 通番号の派生系列（例: 1z / 1za / 1zb）を数字だけの通番号と混同しない。
  // 入力された系列を完全一致で選び、z系統も元商品として読み込めるようにする。
  const source = rows.find(row => productSerial(row.sku, row.lot_seq).toLowerCase() === key);
  if (!source) return null;
  const { data: reference, error: referenceError } = await getSupabase()
    .from('items').select('marketplace_item_id,marketplace_url,marketplace').eq('id', source.id).maybeSingle();
  if (referenceError) throw referenceError;
  const nextSuffixLength = Math.max(0, ...rows.map(row => {
    const match = row.sku.match(/^\d+([a-z]*)-/i);
    return match?.[1]?.length ?? 0;
  })) + 1;
  return {
    ...source,
    ...(await fetchInventoryMarketplaceLabels(source.id)),
    marketplace_item_id: reference?.marketplace_item_id ?? null,
    marketplace_url: purchaseItemUrl(reference?.marketplace ?? null, reference?.marketplace_item_id ?? null, reference?.marketplace_url ?? null),
    original_sku: source.sku,
    sku: source.sku.replace(/^\d+[a-z]*(?=-)/i, `${lotSeq}${'a'.repeat(nextSuffixLength)}`),
  };
}

export async function updateSpareAccessory(id: string, field: SpareAccessoryField, value: string | number | null): Promise<void> {
  const patch = field === 'marketplace'
    ? value ? purchaseSourceFields(String(value)) : { marketplace: null, purchase_account_id: null }
    : { [field]: field === 'usage_note' ? usageRecordText(value == null ? null : String(value)) : value };
  const { data, error } = await getSupabase().from('spare_accessories').update(patch).eq('id', id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('予備付属品が別の画面で変更されたか、更新できません。一覧を読み直してください。');
}

export async function updateSpareAccessoryOwner(id: string, ownerStaffId: string | null, ownerName: string | null): Promise<void> {
  const { data, error } = await getSupabase().from('spare_accessories').update({ owner_staff_id: ownerStaffId, owner_name: ownerName }).eq('id', id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('予備付属品が別の画面で変更されたか、更新できません。一覧を読み直してください。');
}

export async function fetchCards(purpose: 'purchase' | 'expense' = 'purchase'): Promise<{ id: string; name: string }[]> {
 return sessionRead(`master:cards:${purpose}`,30000,async()=>{
  const query = getSupabase().from('payment_cards').select('id, name').eq('is_active', true).order('name');
  if (purpose === 'purchase') query.eq('expense_only', false);
  const { data, error } = await query;
  if (error) throw error;
  const paymentOrder = ['PayPayカード', 'セゾンカード', 'アメックスカード', 'メルカリ残高', 'Amazon1売上金', 'Amazon2売上金', '楽天カード', '振込', '現金'];
  return ((data ?? []) as { id: string; name: string }[]).sort((a, b) => {
    const rank = (name: string) => { const index = paymentOrder.indexOf(name); return index < 0 ? paymentOrder.length : index; };
    return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, 'ja');
  });
 });
}

// 2026-12-02：ダッシュボードの集計は、DBに残した15分以内の結果を返し、なければその場で計算する（read_dashboard_cached。裏での計算し直しは 2026-12-29 に止めた）。
// 何人が何回開いても集計は増えないので、DB全体が詰まらない。fresh は残した結果を使わずに計算し直す。
async function readDashboardCached<T>(name: string, args: Record<string, unknown> = {}, fresh = false): Promise<T> {
  const { data, error } = await getSupabase().rpc('read_dashboard_cached', { p_name: name, p_args: args, p_fresh: fresh });
  if (error) throw error;
  return data as T;
}

export async function fetchStockSummary(fresh = false): Promise<StockSummary | null> {
  return (await readDashboardCached<StockSummary | null>('stock', {}, fresh)) ?? null;
}

export async function fetchMonthly(fresh = false): Promise<MonthlySummary[]> {
  return (await readDashboardCached<MonthlySummary[] | null>('monthly', {}, fresh)) ?? [];
}

export const workloadMetrics = [
  { key: 'on_hand', label: '手元にある在庫', bucket: null },
  { key: 'awaiting_receipt', label: '受取前', bucket: '受取前' },
  { key: 'inspecting', label: '検品中', bucket: '検品中' },
  { key: 'amazon_returns', label: 'Amazon返品', bucket: 'Amazon返品' },
  { key: 'awaiting_registration', label: '商品登録前', bucket: '登録前' },
  { key: 'listed_on_hand', label: '出品中・手元', bucket: '手元出品' },
  { key: 'listed_in_fba', label: '出品中・FBA倉庫', bucket: 'FBA出品' },
  { key: 'trading_unshipped', label: '取引中・発送前', bucket: '発送前' },
  { key: 'trading_shipped', label: '取引中・発送済み', bucket: '発送済み' },
  { key: 'defective_on_hand', label: '動作不良・手元', bucket: '手元不良' },
] as const;
export type WorkloadMetric = typeof workloadMetrics[number];
export type DelivererWorkload = { deliverer_id: string; deliverer_name: string } & Record<WorkloadMetric['key'], number>;

export type DashboardScope = 'all' | 'mine';
export type DashboardMonth = Pick<MonthlySummary, 'month' | '仕入数' | '仕入金額' | '販売数' | '売上' | '振込金額' | '粗利益' | '経費' | '純利益'>;
export type DashboardStock = Pick<StockSummary, '現在庫数' | '売上見込み合計' | '見込み利益合計'>;
export type DashboardPurchaserSummary = {
  stock: DashboardStock;
  months: DashboardMonth[];
  workload: Omit<DelivererWorkload, 'deliverer_name'>[];
};

export async function fetchDashboardPurchaseForecast(month: string, fresh = false): Promise<Record<DashboardScope, number>> {
  return readDashboardCached<Record<DashboardScope, number>>('purchase_forecast', { month: `${month}-01` }, fresh);
}

export async function fetchDashboardPurchaserSummary(fresh = false): Promise<DashboardPurchaserSummary> {
  return readDashboardCached<DashboardPurchaserSummary>('purchaser_summary', {}, fresh);
}

export async function fetchFbaInboundHistory(): Promise<FbaHistoryPlan[]> {
  const { data, error } = await getSupabase().rpc('admin_fba_inbound_history', { p_limit: 300 });
  if (error) throw new Error(error.code === '42501' ? 'FBA納品の履歴は管理者だけが見られます。' : 'FBA納品の履歴を読み込めませんでした。時間をおいて再読み込みしてください。');
  return Array.isArray(data) ? data as FbaHistoryPlan[] : [];
}

export async function fetchWorkload(fresh = false): Promise<DelivererWorkload[]> {
  return (await readDashboardCached<DelivererWorkload[] | null>('workload', {}, fresh)) ?? [];
}

export interface ItemFilter {
  statuses?: string[];
  delivererIds?: string[];
  query?: string;
  queryField?: InventorySearchField;
  unsoldOnly?: boolean;
  purchasedFrom?: string;
  purchasedTo?: string;
}

export type WorkloadItem = Pick<ItemView, 'id' | 'lot_seq' | 'sku' | 'title' | 'model_no' | 'status' | 'marketplace' | 'sales_channel' | 'purchased_at' | 'packed_on' | 'shipped_on'>;

export async function fetchWorkloadDetail(delivererId: string, metric: WorkloadMetric, scope: DashboardScope = 'all'): Promise<WorkloadItem[]> {
  return readAllRows<WorkloadItem>(async (from, to) => {
    const query = getSupabase().from(scope === 'mine' ? 'v_dashboard_purchaser_workload_items' : 'v_deliverer_stock_workload_items')
      .select('id,lot_seq,sku,title,model_no,status,marketplace,sales_channel,purchased_at,packed_on,shipped_on')
      .eq('deliverer_id', delivererId);
    const filtered = metric.bucket === null ? query.eq('on_hand', true) : query.eq('bucket', metric.bucket);
    const { data, error } = await filtered.order('lot_seq', { ascending: false }).order('id').range(from, to);
    if (error) throw new Error(error.message);
    return (data ?? []) as WorkloadItem[];
  });
}

export async function saveExpense(input: ExpenseInput): Promise<void> {
  return saveExpenses([input]);
}

export async function updateExpense(input: ExpenseInput, original: ExpenseInput): Promise<void> {
  validateExpense(input);
  const { id, ...fields } = input;
  let request = getSupabase().from('expenses').update(fields).eq('id', id).is('deleted_at', null);
  for (const [key, value] of Object.entries(original)) {
    if (key === 'id') continue;
    request = value === null ? request.is(key, null) : request.eq(key, value);
  }
  const { data, error } = await request.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('明細が別の画面で変更されたか、更新できません。一覧を読み直してから編集してください。');
}

export async function saveExpenses(inputs: ExpenseInput[]): Promise<void> {
  if (inputs.length === 0 || inputs.length > 120) throw new Error('登録する経費は1〜120件で指定してください。');
  inputs.forEach(validateExpense);
  const { error } = await getSupabase().from('expenses').insert(inputs);
  if (!error) return;
  // Reuse the form's UUID after an uncertain network result, without duplicating an expense.
  if (error.code === '23505') {
    const { data, error: readError } = await getSupabase().from('expenses').select('*').is('deleted_at', null).in('id', inputs.map(input => input.id));
    if (!readError && data?.length === inputs.length && inputs.every(input => {
      const saved = data.find(row => row.id === input.id);
      return saved && Object.entries(input).every(([key, value]) => saved[key] === value);
    })) return;
    throw new Error('前回の保存内容と異なります。保存済みの可能性があるため、再登録を中止しました。');
  }
  throw new Error(error.message);
}

// 2026-12-04 ユーザー指示：アスクルから取り込んだ経費の支払い方法はセゾンカード。
async function askulPaymentCardId(): Promise<string> {
  const { data, error } = await getSupabase().from('payment_cards').select('id').eq('name', 'セゾンカード').eq('is_active', true).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('支払い方法「セゾンカード」が見つからないため、取り込みを中止しました。');
  return data.id as string;
}

export async function importAskulExpenses(source: readonly AskulExpenseInput[]) {
  const cardId = await askulPaymentCardId();
  const rows = source.map(row => ({ ...row, card_id: cardId }));
  let inserted = 0;
  let assignedExisting = 0;
  let quantitiesAdded = 0;
  for (let start = 0; start < rows.length; start += askulExpenseBatchSize) {
    const batch = rows.slice(start, start + askulExpenseBatchSize);
    const { data, error } = await getSupabase().from('expenses')
      .upsert(batch, { onConflict: 'id', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(error.message);
    inserted += data?.length ?? 0;
    const added = new Set(data?.map(row => row.id));
    const metadata = batch.flatMap(row => !added.has(row.id) && row.askul_item !== null && row.askul_quantity !== null
      ? [{ id: row.id, item: row.askul_item, quantity: row.askul_quantity }] : []);
    if (metadata.length) {
      const { data: filled, error: metadataError } = await getSupabase()
        .rpc('fill_askul_material_quantities', { p_rows: metadata });
      if (metadataError) throw new Error(metadataError.message);
      quantitiesAdded += Number(filled ?? 0);
    }
    const assignments = new Map<string, string[]>();
    for (const row of batch) {
      if (!row.staff_id || added.has(row.id)) continue;
      const ids = assignments.get(row.staff_id) ?? [];
      ids.push(row.id);
      assignments.set(row.staff_id, ids);
    }
    for (const [staffId, ids] of assignments) {
      const { data: updated, error: updateError } = await getSupabase().from('expenses')
        .update({ staff_id: staffId }).in('id', ids).is('staff_id', null).is('deleted_at', null)
        .like('memo', 'アスクル %').select('id');
      if (updateError) throw new Error(updateError.message);
      assignedExisting += updated?.length ?? 0;
    }
  }
  return { inserted, skipped: rows.length - inserted, assignedExisting, quantitiesAdded };
}

export async function fetchMaterialPurchases(month: string): Promise<MaterialPurchase[]> {
  const { from, until } = materialPurchaseWindow(month);
  return readAllRows<MaterialPurchase & { id: string }>(async (start, end) => {
    const { data, error } = await getSupabase().from('expenses')
      .select('id,incurred_on,name,staff_id,amount,askul_item,askul_quantity')
      .is('deleted_at', null).not('askul_quantity', 'is', null)
      .gte('incurred_on', from).lt('incurred_on', until)
      .order('incurred_on').order('id').range(start, end);
    if (error) throw new Error(error.message);
    return (data ?? []) as (MaterialPurchase & { id: string })[];
  });
}

export async function fetchMaterialWorkload(month: string): Promise<Map<string, MaterialWorkload>> {
  const { until } = materialPurchaseWindow(month);
  type WorkItem = Pick<ItemView, 'id' | 'deliverer_id' | 'title' | 'model_no'>;
  const items = await readAllRows<WorkItem>(async (start, end) => {
    const { data, error } = await getSupabase().from('v_items')
      .select('id,deliverer_id,title,model_no').eq('is_accessory', false).not('deliverer_id', 'is', null)
      .gte('packed_on', month + '-01').lt('packed_on', until).order('id').range(start, end);
    if (error) throw new Error(error.message);
    return (data ?? []) as WorkItem[];
  });
  const workload = new Map<string, MaterialWorkload>();
  for (const item of items) {
    if (!item.deliverer_id) continue;
    const counts = workload.get(item.deliverer_id) ?? { completedItems: 0, recorderItems: 0 };
    counts.completedItems++;
    if (catalogProductCategory(item) === 'ブルーレイレコーダー') counts.recorderItems++;
    workload.set(item.deliverer_id, counts);
  }
  return workload;
}

export async function analyzeMaterialPurchases(rows: MaterialAnalysisInput[], bubbleWrap: BubbleWrapEstimate[]): Promise<MaterialAnalysis> {
  const { data, error } = await getSupabase().functions.invoke<MaterialAnalysis>('askul-material-analysis', { body: { rows, bubbleWrap } });
  if (error) {
    const response = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
    throw new Error(typeof response?.error === 'string' ? response.error : 'Geminiの分析を取得できませんでした。');
  }
  if (!data) throw new Error('Geminiの分析結果を取得できませんでした。');
  return data;
}

export async function fetchAskulDeliveryProfiles(): Promise<{ staff_id: string; address: string }[]> {
  const { data, error } = await getSupabase().from('delivery_invoice_profiles')
    .select('staff_id,address:details->>address').not('details->>address', 'is', null);
  if (error) throw new Error(error.message);
  return (data ?? []).flatMap(row => typeof row.address === 'string' && row.address.trim()
    ? [{ staff_id: row.staff_id as string, address: row.address }] : []);
}

export async function fetchExpenseStaffNames(): Promise<Record<string, string>> {
  return sessionRead('master:expense-staff-names', 30000, async () => {
    const { data, error } = await getSupabase().from('staff').select('id,code,name,display_name');
    if (error) throw new Error(error.message);
    return Object.fromEntries((data ?? []).map(person => [person.id, staffDisplayName(person)]));
  });
}

export async function fetchExpenses(): Promise<ExpenseInput[]> {
  return readAllRows<ExpenseInput>(async (from, to) => {
    const { data, error } = await getSupabase().from('expenses')
      .select('id,incurred_on,category,name,amount,card_id,staff_id,memo')
      .is('deleted_at', null)
      .order('incurred_on', { ascending: false }).order('id').range(from, to);
    if (error) throw new Error(error.message);
    return (data ?? []) as ExpenseInput[];
  });
}

export type AmazonUnreflectedPayment = {
  id: string;
  date: string;
  account: string;
  description: string;
  kind: string;
  partiallyReflected: boolean;
  canReflect: boolean;
  amount: number | null;
  currency: string | null;
};

export async function fetchAmazonUnreflectedPayments(): Promise<AmazonUnreflectedPayment[]> {
  return readAllRows(async offset => {
    const { data, error } = await getSupabase().functions.invoke<{ rows: AmazonUnreflectedPayment[] }>('amazon-payments', {
      body: { action: 'unreflected', offset },
    });
    if (error || !Array.isArray(data?.rows)) throw new Error('Amazonの未反映分を読み込めませんでした。');
    return data.rows;
  });
}

export async function reviewAmazonPayment(paymentId: string, decision: 'reflect' | 'delete') {
  const { data, error } = await getSupabase().functions.invoke<{ message: string; removed?: boolean; expenseChanged?: boolean }>('amazon-payments', {
    body: { action: 'review-payment', paymentId, decision },
  });
  if (error) {
    const response = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
    throw new Error(typeof response?.error === 'string' ? response.error : 'Amazonの明細を更新できませんでした。');
  }
  if (!data?.message) throw new Error('Amazonの明細の更新結果を確認できませんでした。');
  return data;
}

// 入力待ちを未反映分から外す（論理削除。経費そのものは作らない）。
export async function deleteExpenseDraft(id: string): Promise<void> {
  const { data, error } = await getSupabase().from('expense_drafts')
    .update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('入力待ちが見つかりません。再読み込みしてください。');
}

export async function fetchExpenseDrafts(): Promise<ExpenseDraft[]> {
  return readAllRows<ExpenseDraft>(async (from, to) => {
    const { data, error } = await getSupabase().from('expense_drafts')
      .select('id,target_month,category,name,card_id').is('deleted_at', null).order('target_month').order('id').range(from, to);
    if (error) throw new Error(error.message);
    return (data ?? []) as ExpenseDraft[];
  });
}

export async function fetchExpenseReimbursements(): Promise<ExpenseReimbursement[]> {
  return readAllRows<ExpenseReimbursement>(async (from, to) => {
    const { data, error } = await getSupabase().from('v_expense_reimbursements')
      .select('id,spent_on,staff_id,description,category,amount,approved,included_in_expense,billing_month')
      .order('spent_on', { ascending: false }).order('id').range(from, to);
    if (error) throw new Error(error.message);
    return (data ?? []) as ExpenseReimbursement[];
  });
}

export async function excludeExpenseReimbursements(ids: string[]): Promise<number> {
  const { data, error } = await getSupabase().from('invoice_receipts')
    .update({ include_in_invoice: false }).in('id', ids).eq('include_in_invoice', true).select('id');
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

export async function deleteExpenses(rows: ExpenseInput[], requestId: string): Promise<number> {
  if (!rows.length || rows.length > 1000) throw new Error('削除する経費を1〜1,000件選択してください。');
  const { data, error } = await getSupabase().rpc('delete_expenses', { p_rows: rows, p_request_id: requestId });
  if (error) throw new Error(error.message);
  if (data !== rows.length) throw new Error('削除結果を確認できません。同じ確認画面から再試行してください。');
  return data;
}

export type MonthlyDetailItem = Pick<ItemView, 'id' | 'lot_seq' | 'sku' | 'is_accessory' | 'title' | 'marketplace' | 'purchased_at' | 'sold_on' | 'cost_amount' | 'sold_price' | 'payout_amount' | 'refund_amount' | 'profit'> & { shipping_cost: number; other_cost: number };
export async function fetchMonthlyDetail(month: string, kind: 'purchase' | 'sale' | 'expense' | 'profit', scope: DashboardScope = 'all') {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('対象月が不正です。');
  const year = Number(month.slice(0, 4)), monthNumber = Number(month.slice(5));
  const from = month + '-01';
  const to = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const purchaseTable = scope === 'mine' ? 'v_dashboard_purchaser_purchases' : 'items';
  const salesTable = scope === 'mine' ? 'v_dashboard_purchaser_sales' : 'v_financial_sales';
  const items = kind === 'expense' ? Promise.resolve([] as MonthlyDetailItem[]) : readAllRows<MonthlyDetailItem>(async (start, end) => {
    const dateColumn = kind === 'purchase' ? 'purchased_at' : 'sold_on';
    const { data, error } = await getSupabase().from(kind === 'purchase' ? purchaseTable : salesTable)
      .select('id,lot_seq,sku,is_accessory,title,marketplace,purchased_at,sold_on,cost_amount,sold_price,payout_amount,refund_amount,profit,shipping_cost,other_cost')
      .gte(dateColumn, from).lte(dateColumn, to).order('lot_seq', { ascending: false }).order('id').range(start, end);
    if (error) throw new Error(error.message);
    return (data ?? []) as MonthlyDetailItem[];
  });
  const expenses = kind !== 'expense' && kind !== 'profit' ? Promise.resolve([] as ExpenseInput[]) : readAllRows<ExpenseInput>(async (start, end) => {
    const { data, error } = await getSupabase().from(scope === 'mine' ? 'v_dashboard_purchaser_expenses' : 'expenses')
      .select('id,incurred_on,category,name,amount,card_id,staff_id,memo')
      .is('deleted_at', null).gte('incurred_on', from).lte('incurred_on', to).order('incurred_on').order('id').range(start, end);
    if (error) throw new Error(error.message);
    return (data ?? []) as ExpenseInput[];
  });
  const [itemRows, expenseRows] = await Promise.all([items, expenses]);
  return { items: itemRows, expenses: expenseRows };
}

export type InventoryItem = ItemView & InventoryMarketplaceLabels & {
  untracked_sender_prefecture_city?: string | null;
  untracked_sender_name?: string | null;
  untracked_shipping_method?: string | null;
  untracked_sender_account?: string | null;
  inventory_parent_serial?:string|null;
  inventory_group_serial?:string|null;
  inventory_parent_status?:string|null;
  inventory_parent_purchased_at?:string|null;
  product_row_count: number; product_cost: number; sale_row_count: number;
  product_sale_conflict: boolean; product_sold_on: string | null;
  product_sold_price: number | null; product_payout_amount: number | null;
  product_id: string | null; product_no: number | null; amazon_image_url: string | null;
  amazon_refund_amount: number; non_amazon_refund_amount: number;
  inventory_refund_amount: number;
  latest_comment: string | null;
  product_profit: number | null;
  marketplace_item_id: string | null;
};

type PurchaseReference = Pick<ItemView, 'id' | 'sku' | 'marketplace' | 'marketplace_url'> & {
  marketplace_item_id: string | null;
};

async function fetchPurchaseReferences(): Promise<PurchaseReference[]> {
  return readAllRows<PurchaseReference>(async (from, to) => {
    const { data, error } = await getSupabase().from('items')
      .select('id,sku,marketplace,marketplace_url,marketplace_item_id')
      .order('id').range(from, to);
    if (error) throw new Error(error.message);
    return (data ?? []) as PurchaseReference[];
  });
}

/** Read every authorized purchase row so a lot split across pages is still one product. */
export async function fetchSaleRows(): Promise<SaleRow[]> {
  const rows: SaleRow[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await getSupabase().from('v_financial_sales')
      .select('id,lot_seq,sku,is_accessory,cost_amount,sold_on,sold_price,payout_amount,family_key')
      .order('id').range(offset, offset + 499);
    if (error) throw error;
    rows.push(...(data ?? []) as SaleRow[]);
    if ((data?.length ?? 0) < 500) return rows;
  }
}

export async function fetchItems(filter: ItemFilter = {}, signal?: AbortSignal, onProgress?: (result: { items: InventoryItem[]; count: number }) => void): Promise<{ items: InventoryItem[]; count: number }> {
  const selectedStatuses = filter.statuses;
  const hasStatusFilter = selectedStatuses !== undefined;
  const unsoldOnly = selectedStatuses?.includes('__unsold__') ?? filter.unsoldOnly ?? false;
  const statusValues = selectedStatuses?.filter(value => value !== '__unsold__' && !value.startsWith('marketplace:')) ?? [];
  const marketplaces = selectedStatuses?.filter(value => value.startsWith('marketplace:')).map(value => value.slice('marketplace:'.length)) ?? [];
  if ((hasStatusFilter && statusValues.length === 0 && marketplaces.length === 0) || filter.delivererIds?.length === 0) return { items: [], count: 0 };
  const read = async (from: number, to: number): Promise<InventoryItem[]> => {
    let q = getSupabase().from('v_inventory_display').select('*')
      .order('lot_seq', { ascending: false }).order('is_accessory').order('sku')
      .order('purchased_at', { ascending: false, nullsFirst: false }).order('id')
      .range(from, to);

    // Narrow exact serial searches before reading the expensive display view.
    // The existing client matcher still decides which suffixes are shown.
    if (filter.queryField === 'serial') {
      const serial = filter.query?.normalize('NFKC').trim().toLowerCase();
      const numericPart = serial?.match(/^([0-9]+)[a-z]*$/)?.[1];
      const lot = numericPart ? Number(numericPart) : NaN;
      if (Number.isSafeInteger(lot) && lot >= 0 && lot <= 2147483647) q = q.eq('lot_seq', lot);
    }
    if (hasStatusFilter) {
      if (statusValues.length && marketplaces.length) {
        q = q.or(`status.in.(${statusValues.join(',')}),marketplace.in.(${marketplaces.join(',')})`);
      } else if (statusValues.length) q = q.in('status', statusValues);
      else q = q.in('marketplace', marketplaces);
    }
    if (filter.delivererIds && filter.delivererIds.length) q = q.in('deliverer_id', filter.delivererIds);
    if (unsoldOnly) q = q.eq('sale_row_count', 0).neq('status', '返品処理');
    if (filter.purchasedFrom) q = q.gte('purchased_at', filter.purchasedFrom);
    if (filter.purchasedTo) q = q.lte('purchased_at', filter.purchasedTo);
    if (signal) q = q.abortSignal(signal);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []) as InventoryItem[];
  };
  const items: InventoryItem[] = [];
  for (let from = 0; ; ) {
    const pageSize = onProgress && from === 0 ? 80 : 1000;
    const batch = await read(from, from + pageSize - 1);
    items.push(...batch);
    onProgress?.(inventoryResult(items, filter));
    if (batch.length < pageSize) return inventoryResult(items, filter);
    from += pageSize;
  }
}

function inventoryResult(items: InventoryItem[], filter: ItemFilter): { items: InventoryItem[]; count: number } {
  const needle = filter.query?.trim().toLocaleLowerCase();
  const filteredItems = needle ? items.filter(item => {
    if (filter.queryField) return matchesInventorySearch(item, filter.queryField, filter.query!);
    return [item.sku, item.title, item.asin, item.model_no, item.tracking_no, item.marketplace_item_id]
      .some(value => value?.toLocaleLowerCase().includes(needle));
  }) : items;
  const groupedItems = [...filteredItems].sort((a, b) =>
    b.lot_seq - a.lot_seq ||
    productSerial(a.sku, a.lot_seq).localeCompare(productSerial(b.sku, b.lot_seq), 'en') ||
    Number(a.is_accessory) - Number(b.is_accessory) ||
    (b.purchased_at ?? '').localeCompare(a.purchased_at ?? '') ||
    a.sku.localeCompare(b.sku) ||
    a.id.localeCompare(b.id),
  );
  return {
    items: groupedItems.map(item => ({
      ...item,
      marketplace_item_id: item.marketplace_item_id ?? null,
    })),
    count: productCount(filteredItems),
  };
}

async function fetchInventoryMarketplaceLabels(id: string): Promise<InventoryMarketplaceLabels> {
  const { data, error } = await getSupabase().rpc('inventory_marketplace_accounts', { p_item_id: id });
  if (error) throw error;
  return data ?? {};
}

export async function fetchInventoryItem(id: string): Promise<InventoryItem> {
  const [{ data, error }, accounts] = await Promise.all([
    getSupabase().from('v_inventory_display').select('*').eq('id', id).single(),
    fetchInventoryMarketplaceLabels(id),
  ]);
  if (error) throw error;
  return { ...data, ...accounts } as InventoryItem;
}

export async function fetchInventoryPaymentCard(id: string): Promise<string | null> {
  const { data, error } = await getSupabase().from('items').select('card_id').eq('id', id).single();
  if (error) throw error;
  return data.card_id as string | null;
}

export async function fetchInventoryReturnReason(id: string): Promise<string | null> {
  const { data, error } = await getSupabase().from('items').select('return_reason').eq('id', id).single();
  if (error) throw error;
  return data.return_reason as string | null;
}

export async function createItem(input: ItemInsert, spareId?: string): Promise<{ id: string; sku: string; accessory_sku?: string }> {
  const normalizedInput = input;
  if (normalizedInput.marketplace === 'Amazon返品' && normalizedInput.is_accessory && !normalizedInput.lot_seq) {
    throw new Error('Amazon返品の付属品には本体と同じ通し番号を入力してください。');
  }
  if (normalizedInput.is_accessory) {
    if (!normalizedInput.lot_seq) throw new Error('付属品には本体と同じ通番号を入力してください。');
    const { data: parents, error: parentError } = await getSupabase()
      .from('items').select('id,sku,lot_seq').eq('lot_seq', normalizedInput.lot_seq).eq('is_accessory', false);
    if (parentError) throw parentError;
    if (!parents?.length) throw new Error('この通番号の本体が見つかりません。本体を先に登録してください。');
    const exact = parents.filter(parent => productSerial(parent.sku, parent.lot_seq) === productSerial(normalizedInput.sku ?? '', normalizedInput.lot_seq));
    if ((parents.length > 1 || normalizedInput.sku) && exact.length !== 1) {
      throw new Error('同じ通番号の本体が複数あるため、SKUまたは商品ID・仕入先URLで対象を一意にしてください。');
    }
  }
  if (spareId) {
    const { data, error } = await getSupabase().rpc('register_item_with_spare', { p_item: normalizedInput, p_spare_id: spareId });
    if (error) throw error;
    return data as { id: string; sku: string; accessory_sku?: string };
  }
  const { data, error } = await getSupabase()
    .from('items').insert(normalizedInput).select('id, sku').single();
  if (error) throw error;
  return data as { id: string; sku: string };
}

// 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」：拡張機能が購入手続きの画面で控えた支払い方法。
export interface PurchasePaymentHint { method: 'card' | 'balance' | 'other'; card_last4: string | null; label: string; card_id: string | null; card_name: string | null; observed_at: string }
// 2026-12-22 ユーザー指示：ヤフオクで着払いなら、納品担当者への申し送りに「着払いです。」を自動で入れる。
// 出品ページの送料の設定をサーバー（Edge関数）で読む。読めなければ null。
export async function fetchPurchaseDraftCod(draftId: string): Promise<boolean | null> {
  const { data, error } = await getSupabase().functions.invoke<{ cod: boolean | null }>('purchase-draft-shipping', { body: { draftId } });
  if (error) throw error;
  return typeof data?.cod === 'boolean' ? data.cod : null;
}
export async function fetchPurchasePaymentHint(marketplace: string, itemId: string): Promise<PurchasePaymentHint | null> {
  const { data, error } = await getSupabase().rpc('purchase_payment_hint', { p_marketplace: marketplace, p_item_id: itemId });
  if (error) throw error;
  return ((data ?? []) as PurchasePaymentHint[])[0] ?? null;
}
export async function learnPaymentCardNumber(last4: string, cardId: string): Promise<void> {
  const { error } = await getSupabase().rpc('learn_payment_card_number', { p_last4: last4, p_card_id: cardId });
  if (error) throw error;
}

export async function fetchPurchaseDrafts(): Promise<PurchaseDraft[]> {
  const { data, error } = await getSupabase().from('marketplace_purchase_drafts')
    .select('*').eq('state', 'draft').order('first_seen_at', { ascending: false }).limit(500);
  if (error) throw error;
  return (data ?? []) as PurchaseDraft[];
}

// 2026-12-29 ユーザー指示「購入日は支払い日だから」：一覧を読んだあとに支払った分も、登録する時に支払い日を入れる。
export async function fetchPurchaseDraftDate(id: string): Promise<string | null> {
  const { data, error } = await getSupabase().from('marketplace_purchase_drafts').select('purchased_at').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data?.purchased_at as string | null | undefined) ?? null;
}

export async function dismissPurchaseDraft(id: string): Promise<void> {
  const { data, error } = await getSupabase().from('marketplace_purchase_drafts').update({ state: 'dismissed' })
    .eq('id', id).eq('state', 'draft').select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('仕入れリストが既に変更されています。一覧を再読み込みしてください。');
}

// 2026-12-09 ユーザー指示：仕入れリスト（ヤフオク）で選べる納品担当者（住所を取引画面に入れられる人）。
export async function fetchPurchaseDraftFillStaff(): Promise<string[]> {
  const { data, error } = await getSupabase().from('purchase_draft_fill_staff').select('staff_id');
  if (error) throw error;
  return (data ?? []).map(row => String((row as { staff_id: string }).staff_id));
}

export async function updatePurchaseDraftDeliverer(id: string, delivererId: string | null): Promise<void> {
  const { data, error } = await getSupabase().from('marketplace_purchase_drafts').update({ deliverer_id: delivererId })
    .eq('id', id).eq('state', 'draft').select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('仕入れリストが既に変更されています。一覧を再読み込みしてください。');
}

// 2026-12-19 ユーザー指示：仕入担当者を仕入れリストの段階で選んでおく。
// 2026-12-27 担当者を変えると、DBが商品・価格もその人の商品リストのものに切り替えるので、切り替わった値を返す。
export async function updatePurchaseDraftPurchaser(id: string, purchaserId: string | null): Promise<Pick<PurchaseDraft, 'purchaser_id' | 'product_id' | 'product_no' | 'asin' | 'planned_price' | 'planned_payout'>> {
  const { data, error } = await getSupabase().from('marketplace_purchase_drafts').update({ purchaser_id: purchaserId })
    .eq('id', id).eq('state', 'draft').select('purchaser_id,product_id,product_no,asin,planned_price,planned_payout').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('仕入れリストが既に変更されています。一覧を再読み込みしてください。');
  return data;
}

export async function registerPurchaseDraftSpare(draftId:string,input:{owner_staff_id:string;purchaser_id?:string;title:string;manufacturer:string|null;purchased_at:string;cost_amount:number;model_no?:string|null;asin?:string|null;tracking_no?:string|null}):Promise<string>{
  const {data,error}=await getSupabase().rpc('register_purchase_draft_spare',{p_draft_id:draftId,p_input:input});
  if(error)throw error;
  return data as string;
}

export async function recordSale(itemId: string, sale: {
  sold_on: string; sold_price: number; payout_amount: number;
}) {
  const { data, error } = await getSupabase().from('items').update(sale).eq('id', itemId).is('sold_on', null).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('販売済み、または編集権限がありません。一覧を再読み込みしてください。');
}

export type InventoryEdit = Pick<ItemView,
  'title' | 'asin' | 'tracking_no' | 'purchased_at' | 'cost_amount' | 'is_accessory' |
  'planned_price' | 'planned_payout' | 'packed_on' | 'shipped_on' | 'status' |
  'memo' | 'purchaser_id' | 'deliverer_id' | 'marketplace' | 'condition' |
  'sales_channel' | 'sold_on' | 'sold_price' | 'payout_amount' | 'refund_amount'
> & Pick<InventoryItem, 'amazon_refund_amount' | 'non_amazon_refund_amount' | 'inventory_refund_amount' | 'marketplace_item_id'>;

function normalizeInventoryAsin(value: string | null, productId: string | null): string | null {
  const asin = value?.normalize('NFKC').trim().toUpperCase();
  if (!asin) {
    if (productId) throw new Error('商品リストに紐づく商品にはASINを入力してください。');
    return null;
  }
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error('ASINは半角英数字10文字で入力してください。');
  return asin;
}

export async function updateInventoryItem(item: InventoryItem, fields: InventoryEdit & Pick<ItemInsert, 'sales_account_id' | 'purchase_account_id'> & { card_id?: string | null }): Promise<void> {
  const title = fields.title.trim();
  if (!title || title.length > 500) throw new Error('商品名を入力してください。');
  if (!Number.isSafeInteger(fields.cost_amount) || fields.cost_amount < 0 ||
      (fields.planned_price !== null && (!Number.isSafeInteger(fields.planned_price) || fields.planned_price < 0)) ||
      (fields.planned_payout !== null && (!Number.isSafeInteger(fields.planned_payout) || fields.planned_payout < 0)) ||
      (fields.sold_price !== null && (!Number.isSafeInteger(fields.sold_price) || fields.sold_price < 0)) ||
      (fields.payout_amount !== null && (!Number.isSafeInteger(fields.payout_amount) || fields.payout_amount < 0)) ||
      !Number.isSafeInteger(fields.refund_amount) ||
      !Number.isSafeInteger(fields.amazon_refund_amount) ||
      !Number.isSafeInteger(fields.non_amazon_refund_amount) || fields.non_amazon_refund_amount < 0 ||
      !Number.isSafeInteger(fields.inventory_refund_amount) || fields.inventory_refund_amount < 0) {
    throw new Error('Amazon返金額と返金合計は整数で入力してください。それ以外の金額は0円以上で入力してください。');
  }
  if (!!fields.sold_on !== (fields.sold_price !== null)) throw new Error('販売日と販売価格は両方入力してください。');
  if (fields.status !== item.status) {
    if (!STATUSES.includes(fields.status)) throw new Error('販売状態を選択してください。');
    if (fields.status === '販売済' && !fields.sold_on) throw new Error('販売日と販売価格を入力してください。');
    if (fields.status !== '販売済' && fields.sold_on) throw new Error('販売済から変更するには、販売日と販売価格を空欄にしてください。');
  }
  if (fields.is_accessory && !item.is_accessory) {
    const { data: possibleParents, error: parentError } = await getSupabase().from('items')
      .select('id,sku,lot_seq').eq('lot_seq', item.lot_seq).eq('is_accessory', false);
    if (parentError) throw parentError;
    if (!(possibleParents ?? []).some(parent => parent.id !== item.id && productSerial(parent.sku, parent.lot_seq) === productSerial(item.sku, item.lot_seq))) {
      throw new Error('付属品にするには、同じ商品番号の本体を先に登録してください。');
    }
  }
  const { asin, ...otherFields } = fields;
  const asinChange = asin !== item.asin ? { asin: normalizeInventoryAsin(asin, item.product_id) } : {};
  // 2026-12-22 ユーザー指示：販売想定価格だけを変えたら、振込想定金額をAmazonの手数料APIで計算し直す（振込想定金額も手で変えたときはその値）。
  const priceAsin = payoutAsin(asin);
  if (fields.planned_price !== null && fields.planned_price > 0 && fields.planned_price !== item.planned_price
      && fields.planned_payout === item.planned_payout && priceAsin && !fields.is_accessory) {
    otherFields.planned_payout = await amazonPayoutFor(priceAsin, fields.planned_price);
  }
  const { data, error } = await getSupabase().from('items').update({ ...otherFields, ...asinChange, title })
    .eq('id', item.id).eq('updated_at', item.updated_at).select('status').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('他の画面で変更されたか、編集権限がありません。在庫を読み直してください。');
  if (fields.status !== item.status && data.status !== fields.status) {
    throw new Error(`販売状態は「${inventoryStatusText(data.status)}」のままです。在庫を読み直して、販売日・追跡番号などの記録を確認してください。`);
  }
}

export type ExpenseField = 'incurred_on' | 'category' | 'name' | 'amount' | 'card_id';
export async function updateExpenseField(row: ExpenseInput, field: ExpenseField, value: string): Promise<void> {
  const text = value.trim();
  const next = field === 'amount' ? Number(text) : field === 'card_id' ? text || null : text;
  if (field === 'amount' && (!text || !Number.isSafeInteger(Number(text)))) throw new Error('金額は整数で入力してください。');
  const revised = { ...row, [field]: next } as ExpenseInput;
  validateExpense(revised);
  let request = getSupabase().from('expenses').update({ [field]: next })
    .eq('id', row.id).is('deleted_at', null);
  request = row[field] === null ? request.is(field, null) : request.eq(field, row[field]);
  const { data, error } = await request.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('明細が別の画面で変更されたか、更新できません。一覧を読み直してください。');
}

/** mistaken=true：間違えて付けたリモコン。今の通番号を利用記録に残さず、元の予備を未使用に戻す。 */
export async function moveInventoryAccessoryToSpares(itemId: string, input: SpareAccessoryInput, mistaken = false): Promise<void> {
  const { error } = await getSupabase().rpc('move_inventory_accessory_to_spares', {
    p_item_id: itemId,
    p_spare_input: { ...input, mistaken },
  });
  if (error) throw error;
}

export type SpareInventoryAccessory = Pick<ItemView,
  'id' | 'sku' | 'lot_seq' | 'is_accessory' | 'title' | 'purchaser_id' | 'purchaser_name' | 'deliverer_id' | 'deliverer_name' | 'purchased_at' | 'cost_amount' | 'marketplace' | 'tracking_no' | 'asin' | 'model_no' | 'maker'
> & { marketplace_item_id: string | null };

export async function findInventoryAccessoriesForSpare(serial: string): Promise<SpareInventoryAccessory[]> {
  const match = serial.normalize('NFKC').trim().match(/^(\d+)[a-z]*$/i);
  if (!match) return [];
  const lotSeq = Number(match[1]);
  if (!Number.isSafeInteger(lotSeq) || lotSeq <= 0) return [];
  const { data, error } = await getSupabase().from('v_items')
    .select('id,sku,lot_seq,is_accessory,title,purchaser_id,purchaser_name,deliverer_id,deliverer_name,purchased_at,cost_amount,marketplace,tracking_no,asin,model_no,maker')
    .eq('lot_seq', lotSeq).eq('is_accessory', true);
  if (error) throw error;
  const remotes = (data ?? []).filter(row => row.title.toLocaleLowerCase().includes('リモコン') && productSerial(row.sku,row.lot_seq) === serial.trim().toLowerCase());
  if (!remotes.length) return [];
  const [{ data: references, error: refError }, body] = await Promise.all([
    getSupabase().from('items').select('id,marketplace_item_id').in('id', remotes.map(item => item.id)),
    findInventoryForSpare(serial),
  ]);
  if (refError) throw refError;
  const byId = new Map((references ?? []).map(reference => [reference.id, reference.marketplace_item_id]));
  if (remotes.some(item => !byId.has(item.id))) throw new Error('付属品の在庫が変わりました。通番号を確認して再読み込みしてください。');
  return remotes.map(item => ({ ...item, maker: item.maker?.trim() || body?.maker || null,
    deliverer_id: body?.deliverer_id ?? item.deliverer_id,
    deliverer_name: body?.deliverer_name ?? item.deliverer_name,
    marketplace_item_id: byId.get(item.id) ?? null,
  })).sort((a, b) => a.sku.localeCompare(b.sku) || a.id.localeCompare(b.id));
}

export async function deleteInventoryItem(item: InventoryItem): Promise<void> {
  const { data, error } = await getSupabase().from('items').delete()
    .eq('id', item.id).eq('updated_at', item.updated_at).select('id').maybeSingle();
  if (error?.code === '23503') throw new Error('関連データがあるため削除できません。販売履歴や付属品との紐付きを確認してください。');
  if (error) throw error;
  if (!data) throw new Error('他の画面で変更されたか、削除権限がありません。在庫を再読み込みしてください。');
}

export async function updateProductNumber(item: InventoryItem, productNo: number | null): Promise<void> {
  if (!item.product_id) throw new Error('商品リストに紐付いていないため、品番を編集できません。');
  if (productNo !== null && (!Number.isSafeInteger(productNo) || productNo <= 0)) throw new Error('品番は1以上の整数にしてください。');
  let query = getSupabase().from('products').update({ product_no: productNo }).eq('id', item.product_id);
  query = item.product_no === null ? query.is('product_no', null) : query.eq('product_no', item.product_no);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('商品リストが変更されたか、編集権限がありません。再読み込みしてください。');
}

export type InventoryField = keyof InventoryEdit | 'product_no' | 'model_no' | 'sku' | 'lot_seq';

export async function updateInventoryStatus(
  item: InventoryItem,
  status: ItemStatus,
  sale?: { date: string; price: string; payout: string },
): Promise<void> {
  if (!STATUSES.includes(status)) throw new Error('販売状態を選択してください。');
  if (status === item.status) return;
  if (status !== '販売済' && item.sold_on) {
    throw new Error('販売日が登録されています。商品情報編集で販売日と販売価格を確認し、販売状態と一緒に変更してください。');
  }
  const fields: Partial<Pick<InventoryEdit, 'status' | 'sold_on' | 'sold_price' | 'payout_amount'>> = { status };
  if (status === '販売済') {
    const price = Number(sale?.price);
    const payout = sale?.payout.trim() ? Number(sale.payout) : null;
    if (!sale || !/^\d{4}-\d{2}-\d{2}$/.test(sale.date) || !sale.price.trim() || !Number.isSafeInteger(price) || price < 0) {
      throw new Error('販売日と販売価格を入力してください。');
    }
    if (payout !== null && (!Number.isSafeInteger(payout) || payout < 0)) {
      throw new Error('振込金額は0円以上の整数を入力してください。');
    }
    Object.assign(fields, { sold_on: sale.date, sold_price: price, payout_amount: payout });
  }
  const { data, error } = await getSupabase().from('items').update(fields)
    .eq('id', item.id).eq('updated_at', item.updated_at).select('status').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('他の画面で変更されたか、編集権限がありません。在庫を読み直してください。');
  if (data.status !== status) {
    throw new Error(`現在の商品情報では「${inventoryStatusText(status)}」に変更できません。商品情報編集で販売日・追跡番号などの記録を確認してください。`);
  }
}

/** A cell edit writes only the selected column so another cell cannot be overwritten. */
export async function updateInventoryField(item: InventoryItem, field: InventoryField, value: string): Promise<void> {
  const text = value.trim();
  if (field === 'status') return updateInventoryStatus(item, text as ItemStatus);
  if (field === 'sku' || field === 'lot_seq') {
    const { error } = await getSupabase().rpc('update_item_identity', {
      p_item_id: item.id,
      p_expected_updated_at: item.updated_at,
      p_field: field,
      p_value: field === 'sku' ? normalizeSkuReturnSuffix(text) : text,
    });
    if (error) throw error;
    return;
  }
  if (field === 'product_no') return updateProductNumber(item, text ? Number(text) : null);
  if (field === 'is_accessory') {
    const isAccessory = text === 'true';
    if (isAccessory && !item.is_accessory) {
      const { data: possibleParents, error: parentError } = await getSupabase().from('items')
        .select('id,sku,lot_seq').eq('lot_seq', item.lot_seq).eq('is_accessory', false);
      if (parentError) throw parentError;
      if (!(possibleParents ?? []).some(parent => parent.id !== item.id && productSerial(parent.sku, parent.lot_seq) === productSerial(item.sku, item.lot_seq))) {
        throw new Error('付属品にするには、同じ商品番号の本体を先に登録してください。');
      }
    }
    const { data, error } = await getSupabase().from('items').update({ is_accessory: isAccessory })
      .eq('id', item.id).eq('updated_at', item.updated_at).select('id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('他の画面で変更されたか、編集権限がありません。在庫を読み直してください。');
    return;
  }
  if (field === 'model_no') {
    if (!item.product_id && !item.asin) throw new Error('商品リストに紐付いていないため型番を編集できません。');
    // 2026-12-05 同じASINを管理者ごとに持てるので、商品が未設定ならDBの決め方（仕入担当者の管理者）で1件に決める。
    const productId = item.product_id ?? await catalogProductForItem(item.id, item.asin!);
    if (!productId) throw new Error('商品リストに紐付いていないため型番を編集できません。');
    let query = getSupabase().from('products').update({ model_no: text || null }).eq('id', productId);
    query = item.model_no === null ? query.is('model_no', null) : query.eq('model_no', item.model_no);
    const { data, error } = await query.select('id').maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('型番が変更されたか、編集権限がありません。再読み込みしてください。');
    return;
  }
  if (field === 'title' && (!text || text.length > 500)) throw new Error('商品名を入力してください。');
  const numbers = new Set<InventoryField>(['cost_amount', 'planned_price', 'planned_payout', 'sold_price', 'payout_amount', 'refund_amount', 'inventory_refund_amount', 'amazon_refund_amount', 'non_amazon_refund_amount']);
  if (numbers.has(field) && text && (!Number.isSafeInteger(Number(text)) || (field !== 'amazon_refund_amount' && Number(text) < 0))) {
    throw new Error(field === 'amazon_refund_amount' ? 'Amazon返金額は整数で入力してください（マイナスも入力できます）。' : '金額は0円以上の整数で入力してください。');
  }
  if (field === 'cost_amount' && !text) throw new Error('仕入金額を入力してください。');
  const requiredText = new Set<InventoryField>(['title', 'status', 'marketplace']);
  const next = field === 'asin' ? normalizeInventoryAsin(text, item.product_id) : numbers.has(field) ? (text ? Number(text) : field === 'refund_amount' || field === 'inventory_refund_amount' || field === 'amazon_refund_amount' || field === 'non_amazon_refund_amount' ? 0 : null) : requiredText.has(field) ? text : text || null;
  const patch: Record<string, unknown> = field === 'sales_channel' ? salesDestinationFields(text) : field === 'marketplace' ? purchaseSourceFields(text) : { [field]: next };
  // 2026-12-22 ユーザー指示：販売想定価格を変えたら、振込想定金額も同じ計算（商品リスト登録と同じAmazonの手数料API）で変える。
  const priceAsin = payoutAsin(item.asin);
  if (field === 'planned_price' && typeof next === 'number' && next > 0 && next !== item.planned_price && priceAsin && !item.is_accessory) {
    patch.planned_payout = await amazonPayoutFor(priceAsin, next);
  } else if (field === 'planned_price' && next === null) patch.planned_payout = null;
  const { data, error } = await getSupabase().from('items').update(patch).eq('id', item.id).eq('updated_at', item.updated_at).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('他の画面で変更されたか、編集権限がありません。在庫を読み直してください。');
}

export type ProductField = 'asin' | 'model_no' | 'product_no' | 'maker' | 'genre' | 'turnover' |
  'list_price' | 'payout_estimate' | 'target_profit_rate' | 'target_cost' | 'has_sold_before' | 'color' | 'variant_label' | 'note';

/** 商品リストから本当に消す（2026-11-30 ユーザー指定）。在庫とつながっている商品は消さずに残す。 */
export async function deleteProducts(ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  if (unique.length > 1000) throw new Error('一度に削除できる商品は1000件までです。');
  const { data, error } = await getSupabase().rpc('delete_catalog_products', { p_ids: unique });
  if (error) throw error;
  return ((data ?? []) as { id: string; deleted: boolean }[]).filter(row => row.deleted).map(row => row.id);
}

/**
 * 商品リスト登録の拡張機能と同じ計算（2026-11-17 ユーザー指定）：
 * 振込想定金額 ＝ 販売想定金額 − Amazonの手数料見積もり − 500円（Edge Function amazon-catalog-estimate）。
 * 仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%（利益率は販売価格（販売想定金額）に対する割合（2026-11-29 ユーザー指定）。以前は振込想定金額に掛けていた）。
 * 利益率は商品ごとに入力した値を優先し、
 * 空欄なら 23%（1万円以下）／20%（5万円以下）／5万円超は低回転20%・中回転/高回転17%
 * （2026-11-24 ユーザー指定、5万円超の低回転は 2026-12-04 ユーザー指定。DB の app.rule_profit_rate と同じ）。
 */
export function ruleProfitRate(payout: number, turnover: string | null = null): number {
  return payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17;
}

export function targetCostFor(price: number, payout: number, profitRate: number | null = null, turnover: string | null = null): number {
  const rate = profitRate ?? ruleProfitRate(payout, turnover);
  return Math.max(0, payout - Math.round(price * rate / 100));
}

function parseProfitRate(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > 99) throw new Error('利益率は0〜99の整数（%）で入力してください。');
  return value;
}

export async function amazonPayoutFor(asin: string, price: number): Promise<number> {
  if (!Number.isSafeInteger(price) || price <= 0) throw new Error('販売想定価格は1円以上の整数で入力してください。');
  const { data, error } = await getSupabase().functions.invoke<{ payout?: number }>('amazon-catalog-estimate', { body: { asin, price } });
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || 'Amazonの手数料見積もりを取得できませんでした。時間をおいて保存してください。');
  }
  const payout = data?.payout;
  if (!Number.isSafeInteger(payout) || payout! < 0 || payout! > price) throw new Error('Amazonの手数料見積もりを確認できませんでした。');
  return payout!;
}

export async function amazonProductAmounts(asin: string, price: number, profitRate: number | null = null, turnover: string | null = null): Promise<{ payout_estimate: number; target_cost: number }> {
  const payout = await amazonPayoutFor(asin, price);
  return { payout_estimate: payout, target_cost: targetCostFor(price, payout, profitRate, turnover) };
}

/** 在庫の販売想定価格から振込想定金額を出せるASIN（半角英数字10文字）か。出せなければ null。 */
export function payoutAsin(asin: string | null | undefined): string | null {
  const value = asin?.normalize('NFKC').trim().toUpperCase() ?? '';
  return /^[A-Z0-9]{10}$/.test(value) ? value : null;
}

export async function updateProductField(product: Product, field: ProductField, value: string): Promise<void> {
  const next = field === 'asin' ? value.normalize('NFKC').trim().toUpperCase() : value.trim();
  if (field === 'asin' && !/^[A-Z0-9]{10}$/.test(next)) throw new Error('ASINは英数字10文字で入力してください。');
  if (field === 'turnover' && next && !['高', '中', '低'].includes(next)) throw new Error('回転は高・中・低から選んでください。');
  if (field === 'note' && next.length > 500) throw new Error('メモは500文字までです。');
  const numeric = ['product_no', 'list_price', 'payout_estimate', 'target_cost'].includes(field);
  if (numeric && next && (!Number.isSafeInteger(Number(next)) || Number(next) < (field === 'product_no' ? 1 : 0))) throw new Error('0以上の整数を入力してください（品番は1以上）。');
  const parsed = field === 'target_profit_rate' ? parseProfitRate(next)
    : field === 'has_sold_before' ? next === 'true' : numeric ? next ? Number(next) : null : field === 'asin' ? next : next || null;
  const update: Record<string, unknown> = { [field]: parsed };
  // 利益率を変えたら、今の振込想定金額から仕入れ目標金額を計算し直す（空欄なら決まりの割合）。
  if (field === 'target_profit_rate' && product.payout_estimate !== null && product.list_price !== null) {
    update.target_cost = targetCostFor(product.list_price, product.payout_estimate, parsed as number | null, product.turnover ?? null);
  }
  // 販売想定金額を変えたら、その時だけAmazonの手数料APIで振込想定金額と仕入れ目標金額も計算し直す（2026-11-22 ユーザー指定）。
  if (field === 'list_price' && typeof parsed === 'number' && parsed > 0 && parsed !== product.list_price) {
    Object.assign(update, await amazonProductAmounts(product.asin, parsed, product.target_profit_rate ?? null, product.turnover ?? null));
  }
  // 回転を変えたときの仕入れ目標の計算し直しは、DB のトリガー（products_turnover_target）が行う（2026-12-04）。
  let query = getSupabase().from('products').update(update).eq('id', product.id);
  const current = product[field] ?? null;
  query = current === null ? query.is(field, null) : query.eq(field, current as never);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('商品リストが変更されたか、編集権限がありません。再読み込みしてください。');
}

export type ProductOptionField = 'label' | 'list_price' | 'target_profit_rate' | 'note';

/** 付属品・状態の通りを追加する（同じASIN）。金額は通りごとにAmazonの手数料と利益率で計算する。 */
/** メモ：前後の空白を除き、空なら null。500文字まで（2026-12-07）。 */
function noteValue(raw: string | null | undefined): string | null {
  const text = String(raw ?? '').trim();
  if (text.length > 500) throw new Error('メモは500文字までです。');
  return text || null;
}

export async function addProductOption(product: Pick<Product, 'id' | 'asin' | 'product_no'> & { turnover?: string | null }, input: { label: string; list_price: string; target_profit_rate: string; note?: string }): Promise<void> {
  const label = input.label.trim();
  if (!label) throw new Error('付属品・状態を入力してください。');
  const listPrice = input.list_price.trim() ? Number(input.list_price) : null;
  if (listPrice !== null && (!Number.isSafeInteger(listPrice) || listPrice < 0)) throw new Error('販売想定金額は0円以上の整数で入力してください。');
  const profitRate = parseProfitRate(input.target_profit_rate ?? '');
  const { error } = await getSupabase().from('product_options').insert({
    product_id: product.id, variant_no: 1, label, list_price: listPrice, target_profit_rate: profitRate, note: noteValue(input.note),
    ...(listPrice !== null && listPrice > 0 ? await amazonProductAmounts(product.asin, listPrice, profitRate, product.turnover ?? null) : { payout_estimate: null, target_cost: null }),
  });
  if (error?.code === '23505') throw new Error(error.message.includes('登録済み') ? error.message : `「${label}」は ${product.product_no} に登録済みです。`);
  if (error) throw error;
}

export async function updateProductOption(option: ProductOption, asin: string, field: ProductOptionField, value: string, ownerTurnover: string | null = null): Promise<void> {
  const next = value.trim();
  // 通りの回転が空欄なら商品の回転を使う（決まりの利益率が5万円超で回転により変わるため。2026-12-04）。
  const turnover = option.turnover ?? ownerTurnover;
  const update: Record<string, unknown> = {};
  if (field === 'label') {
    if (!next) throw new Error('付属品・状態を入力してください。');
    update.label = next;
  } else if (field === 'note') {
    update.note = noteValue(next);
  } else if (field === 'target_profit_rate') {
    const rate = parseProfitRate(next);
    update.target_profit_rate = rate;
    if (option.payout_estimate !== null && option.list_price !== null) update.target_cost = targetCostFor(option.list_price, option.payout_estimate, rate, turnover);
  } else {
    const price = next ? Number(next) : null;
    if (price !== null && (!Number.isSafeInteger(price) || price < 0)) throw new Error('販売想定金額は0円以上の整数で入力してください。');
    update.list_price = price;
    if (price !== null && price > 0 && price !== option.list_price) Object.assign(update, await amazonProductAmounts(asin, price, option.target_profit_rate, turnover));
  }
  let query = getSupabase().from('product_options').update(update).eq('id', option.id);
  const current = option[field] ?? null;
  query = current === null ? query.is(field, null) : query.eq(field, current as never);
  const { data, error } = await query.select('id').maybeSingle();
  if (error?.code === '23505') throw new Error(error.message.includes('登録済み') ? error.message : 'その付属品・状態は登録済みです。');
  if (error) throw error;
  if (!data) throw new Error('商品リストが変更されたか、編集権限がありません。再読み込みしてください。');
}

export async function deleteProductOptions(ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const { data, error } = await getSupabase().from('product_options').delete().in('id', unique).select('id');
  if (error) throw error;
  return (data ?? []).map(row => row.id);
}

export type ProductDetailsInput = {
  product_no: string; asin: string; model_no: string; maker: string; genre: string;
  turnover: string; shipping_category: string; shipping_size: string;
  list_price: string; payout_estimate: string; target_profit_rate: string; target_cost: string; has_sold_before: string;
};

export type ProductRegistrationInput = Pick<ProductDetailsInput,
  'asin' | 'model_no' | 'maker' | 'genre' | 'turnover' | 'list_price' | 'target_profit_rate' | 'shipping_category' | 'shipping_size'> & {
  /** 色（任意） */
  color: string;
  /** 付属品・状態（任意） */
  variant_label: string;
  /** メモ（任意、2026-12-07） */
  note?: string;
};

export type ProductCatalogOwner = Pick<Staff, 'id' | 'code' | 'name' | 'display_name'>;

export async function fetchProductCatalogOwners(): Promise<ProductCatalogOwner[]> {
  const { data, error } = await getSupabase().from('staff')
    .select('id,code,name,display_name').eq('role', 'admin').order('code');
  if (error) throw error;
  return data ?? [];
}

export async function updateProductShippingSettings(product: Product, input: { shipping_category: string; shipping_size: string }): Promise<void> {
  if (input.shipping_category && !PRODUCT_SHIPPING_CATEGORIES.some(category => category.value === input.shipping_category)) throw new Error('サイズ区分を選択してください。');
  if (input.shipping_size && !PRODUCT_SHIPPING_SIZES.includes(input.shipping_size)) throw new Error('対応している配送サイズを選択してください。');
  const next = { shipping_category: input.shipping_category || null, shipping_size: input.shipping_size || null };
  // 2027-01-03 ユーザー指示：手入力でサイズ区分（ブルーレイ・モニター）を選んだ物は選んだ方で入札の区分を決める。人が選んだことを残す。
  const byHand = next.shipping_category !== product.shipping_category ? { shipping_category_by_hand: true } : {};
  let query = getSupabase().from('products').update({ ...next, ...byHand }).eq('id', product.id);
  query = product.shipping_category === null ? query.is('shipping_category', null) : query.eq('shipping_category', product.shipping_category);
  query = product.shipping_size === null ? query.is('shipping_size', null) : query.eq('shipping_size', product.shipping_size);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('商品リストのサイズ設定が更新されたため、編集を中止しました。再読み込みしてください。');
}

/** 2026-12-04 ユーザー指示：商品リストのチェックボックス。付けた商品はフリマウォッチの通知（見張り）から外す。 */
export async function updateProductNotifyMuted(product: Product, muted: boolean): Promise<void> {
  const { data, error } = await getSupabase().from('products').update({ notify_muted: muted }).eq('id', product.id)
    .eq('notify_muted', Boolean(product.notify_muted)).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('商品リストが更新されたため、変更を中止しました。再読み込みしてください。');
}

export async function updateProductDetails(product: Product, input: ProductDetailsInput): Promise<void> {
  const asin = input.asin.normalize('NFKC').trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error('ASINは英数字10文字で入力してください。');
  const parseNumber = (key: 'product_no'|'list_price'|'payout_estimate'|'target_cost', min: number) => {
    const raw = input[key].trim(); if (!raw) return null;
    const value = Number(raw); if (!Number.isSafeInteger(value) || value < min) throw new Error(`${key === 'product_no' ? '品番' : '金額'}を確認してください。`); return value;
  };
  const productNo = parseNumber('product_no', 1);
  const listPrice = parseNumber('list_price', 0);
  let payout = parseNumber('payout_estimate', 0);
  let targetCost = parseNumber('target_cost', 0);
  const profitRate = parseProfitRate(input.target_profit_rate ?? '');
  const targetEdited = targetCost !== (product.target_cost ?? null);
  // 販売想定金額を変え、振込想定金額を手で変えていなければ、Amazonの手数料APIで計算し直す。
  // 仕入れ目標を手で入れたときはその値を残す（振込想定金額は必ずAPIの値にする：2026-11-26、DBも古い振込のままの保存を断る）。
  if (listPrice !== null && listPrice > 0 && listPrice !== (product.list_price ?? null)
    && payout === (product.payout_estimate ?? null)) {
    const amounts = await amazonProductAmounts(asin, listPrice, profitRate, input.turnover || null);
    payout = amounts.payout_estimate;
    if (!targetEdited) targetCost = amounts.target_cost;
  } else if (!targetEdited && payout !== null && listPrice !== null
    && (profitRate !== (product.target_profit_rate ?? null) || payout !== (product.payout_estimate ?? null) || listPrice !== (product.list_price ?? null))) {
    // 利益率・振込想定金額・販売想定金額を変えたら、仕入れ目標金額を計算し直す（仕入れ目標を手で入れたときはその値を残す）。
    targetCost = targetCostFor(listPrice, payout, profitRate, input.turnover || null);
  }
  // 回転だけ変えたときは、仕入れ目標が決まりどおりなら DB のトリガーが新しい回転で計算し直す（手入力の値は残す。2026-12-04）。
  if (input.turnover && !PRODUCT_TURNOVER.includes(input.turnover)) throw new Error('回転を選択してください。');
  if (input.shipping_category && !PRODUCT_SHIPPING_CATEGORIES.some(category => category.value === input.shipping_category)) throw new Error('サイズ区分を選択してください。');
  if (input.shipping_size && !PRODUCT_SHIPPING_SIZES.includes(input.shipping_size)) throw new Error('対応している配送サイズを選択してください。');
  const next = {
    product_no: productNo, asin, model_no: input.model_no.trim() || null, maker: input.maker.trim() || null,
    genre: input.genre.trim() || null, turnover: input.turnover || null,
    shipping_category: input.shipping_category || null, shipping_size: input.shipping_size || null,
    list_price: listPrice, payout_estimate: payout, target_profit_rate: profitRate, target_cost: targetCost, has_sold_before: input.has_sold_before === 'true',
  };
  const previous = product as Product & Record<string, unknown>;
  // 2027-01-03 サイズ区分を変えた＝人が選んだ（入札の区分 bid_kind に使う）。
  const byHand = next.shipping_category !== (product.shipping_category ?? null) ? { shipping_category_by_hand: true } : {};
  let query = getSupabase().from('products').update({ ...next, ...byHand }).eq('id', product.id);
  for (const key of Object.keys(next) as (keyof typeof next)[]) {
    const value = previous[key] ?? null;
    query = value === null ? query.is(key, null) : query.eq(key, value as never);
  }
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('商品リストが変更されたか、編集権限がありません。再読み込みしてください。');
}

export async function createProduct(input: ProductRegistrationInput): Promise<void> {
  const asin = input.asin.normalize('NFKC').trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error('ASINは英数字10文字で入力してください。');
  const listPrice = input.list_price.trim() ? Number(input.list_price) : null;
  if (listPrice !== null && (!Number.isSafeInteger(listPrice) || listPrice < 0)) throw new Error('販売想定金額は0円以上の整数で入力してください。');
  if (input.genre && !PRODUCT_GENRES.includes(input.genre)) throw new Error('ジャンルを選択してください。');
  if (input.turnover && !PRODUCT_TURNOVER.includes(input.turnover)) throw new Error('回転を選択してください。');
  if (input.shipping_category && !PRODUCT_SHIPPING_CATEGORIES.some(category => category.value === input.shipping_category)) throw new Error('サイズ区分を選択してください。');
  if (input.shipping_size && !PRODUCT_SHIPPING_SIZES.includes(input.shipping_size)) throw new Error('対応している配送サイズを選択してください。');
  const profitRate = parseProfitRate(input.target_profit_rate ?? '');
  const label = (input.variant_label ?? '').trim();

  // 登録済みのASIN：付属品・状態が違えば、その商品の通りとして追加する。
  // 2026-12-05 同じASINは管理者ごとに1件。自分（ログインしている人）の商品リストの中だけで探す。
  const owner = await myCatalogOwner();
  const { data: existing, error: findError } = await getSupabase().from('products')
    .select('id,asin,product_no,variant_no,variant_label,is_active,turnover').eq('asin', asin).eq('owner_staff_id', owner).maybeSingle();
  if (findError) throw findError;
  if (existing?.is_active) {
    if (!label || label.toLowerCase() === (existing.variant_label ?? '').trim().toLowerCase()) throw new Error(await duplicateProductMessage(asin));
    await addProductOption(existing, { label, list_price: input.list_price, target_profit_rate: input.target_profit_rate ?? '', note: input.note });
    return;
  }

  const { error } = await getSupabase().from('products').insert({
    asin, model_no: input.model_no.trim() || null, maker: input.maker.trim() || null,
    color: (input.color ?? '').trim() || null, variant_label: label || null,
    genre: input.genre || null, turnover: input.turnover || null, list_price: listPrice, target_profit_rate: profitRate,
    shipping_category: input.shipping_category || null, shipping_size: input.shipping_size || null, note: noteValue(input.note),
    // 2027-01-03 管理画面の登録はサイズ区分を人が選ぶ（入札の区分 bid_kind に使う）。
    shipping_category_by_hand: !!input.shipping_category,
    ...(listPrice !== null && listPrice > 0 ? await amazonProductAmounts(asin, listPrice, profitRate, input.turnover || null) : { payout_estimate: null, target_cost: null }),
  });
  if (error?.code === '23505') throw new Error(await duplicateProductMessage(asin));
  if (error) throw error;
}

/** 同じASINは管理者ごとに1件だけ。登録済みの番号を添えて、何をすればよいかを返す。 */
async function duplicateProductMessage(asin: string): Promise<string> {
  const { data } = await getSupabase().from('products').select('product_no,variant_no,is_active').eq('asin', asin).eq('owner_staff_id', await myCatalogOwner()).maybeSingle();
  const no = data?.product_no != null ? `（番号${data.product_no}）` : '';
  if (data && data.is_active === false) return `ASIN ${asin} は以前に登録して削除済みの商品${no}です。同じASINは新しく登録できません。`;
  return `ASIN ${asin} は商品リストに登録済み${no}です。付属品・状態が違うときは「付属品・状態」を入れて登録してください。`;
}

/** ログインしている人が登録するときの商品リストの管理者（DBと同じ決め方）。 */
async function myCatalogOwner(): Promise<string> {
  const { data, error } = await getSupabase().rpc('my_catalog_owner');
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('商品リストの管理者を確認できません。');
  return data;
}

/** 在庫の品物から、つなぐ商品を1件に決める（仕入担当者の管理者の商品を優先）。 */
async function catalogProductForItem(itemId: string, asin: string): Promise<string | null> {
  const { data, error } = await getSupabase().rpc('catalog_product_for_item', { p_item: itemId, p_asin: asin });
  if (error) throw error;
  return typeof data === 'string' ? data : null;
}

/** A draft already identifies its product; do not download the catalog to display it. */
export async function fetchProduct(id:string):Promise<Product|null>{
 const {data,error}=await getSupabase().from('products').select('*').eq('id',id).eq('is_active',true).maybeSingle();
 if(error)throw error;return data as Product|null;
}

export type DailySalesSummary={days:{date:string;amount:number;count:number;profit?:number;estimated?:number;missing?:number}[];conflicts:string[]};
export async function fetchDailySalesSummary(from:string,to:string):Promise<DailySalesSummary>{
 const {data,error}=await getSupabase().rpc('read_daily_sales_summary',{p_from:from,p_to:to});
 if(error)throw error;return data as DailySalesSummary;
}

export async function fetchDashboardDailySales(from: string, to: string): Promise<Record<DashboardScope, DailySalesSummary>> {
  const { data, error } = await getSupabase().rpc('read_dashboard_daily_sales', { p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return data as Record<DashboardScope, DailySalesSummary>;
}

/** 日別売上・利益（「売れました」通知の日で集計。取引中は通知のときの売値と見込みの利益）。 */
export async function fetchDashboardDailySalesByNotice(from: string, to: string): Promise<Record<DashboardScope, DailySalesSummary>> {
  return readDashboardCached<Record<DashboardScope, DailySalesSummary>>('daily_sales_by_notice', { from, to });
}

export async function fetchProducts(query?: string, ownerStaffId?: string): Promise<Product[]> {
  return readAllRows<Product>(async (from, to) => {
    let q = getSupabase().from('products').select('*,product_options(*)').eq('is_active', true).order('product_no').order('variant_no').order('id').range(from, to);
    if (ownerStaffId) q = q.eq('owner_staff_id', ownerStaffId);
    if (query) {
      const term = `%${query.replace(/[(),.%_*"\\]/g, ' ').trim()}%`;
      q = q.or(`product_no_search.ilike.${term},asin.ilike.${term},model_no.ilike.${term},maker.ilike.${term},genre.ilike.${term}`);
    }
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []) as Product[];
  });
}

/** 在庫登録の商品リスト検索。検索に当たった商品のうち、選んだ仕入担当者の商品リストの分が当たっていないASINは、その人の分も読む
 *  （番号・メーカーは商品リストごとにちがうので、同じ商品でも片方しか当たらないことがある）。 */
export async function fetchProductCandidates(query: string, ownerStaffId?: string): Promise<Product[]> {
  const rows = await fetchProducts(query);
  if (!ownerStaffId) return rows;
  const owned = new Set(rows.filter(row => row.owner_staff_id === ownerStaffId).map(row => row.asin?.trim()));
  const missing = [...new Set(rows.map(row => row.asin?.trim()).filter((asin): asin is string => !!asin && !owned.has(asin)))].slice(0, 100);
  if (!missing.length) return rows;
  const { data, error } = await getSupabase().from('products').select('*,product_options(*)').eq('is_active', true)
    .eq('owner_staff_id', ownerStaffId).in('asin', missing);
  if (error) throw error;
  return [...rows, ...((data ?? []) as Product[])];
}

export async function fetchFurimaWatchStock(): Promise<Map<string, number>> {
  const rows = await readAllRows<Pick<ItemView, 'id' | 'asin' | 'sku' | 'lot_seq'>>(async (from, to) => {
    const { data, error } = await getSupabase().from('items')
      .select('id,asin,sku,lot_seq').eq('is_accessory', false)
      .is('sold_on', null).not('asin', 'is', null)
      // 2026-12-11 ユーザー指示：フリマウォッチCSVの在庫数に取引中（注文が入った）を数えない（未発送でも）。
      .in('status', ['受取前', '検品中', '商品登録前', '動作不良', '出品中'])
      .order('id').range(from, to);
    if (error) throw new Error(error.message);
    return data ?? [];
  });
  const stock = new Map<string, Set<string>>();
  for (const item of rows) {
    const asin = item.asin?.trim().toUpperCase();
    if (!asin) continue;
    const serials = stock.get(asin) ?? new Set<string>();
    serials.add(financialProductSerial(item.sku, item.lot_seq) || item.id);
    stock.set(asin, serials);
  }
  return new Map([...stock].map(([asin, serials]) => [asin, serials.size]));
}

export type ProductSaleHistory = {
  id: string;
  product_id: string;
  sku: string;
  sold_on: string;
  sold_price: number | null;
  payout_amount: number | null;
  sales_channel: string | null;
};

/** Past main-item sales linked to the selected product master rows. */
export async function fetchProductSaleHistory(products: Pick<Product, 'id' | 'asin'>[]): Promise<ProductSaleHistory[]> {
  const histories: ProductSaleHistory[] = [];
  for (let start = 0; start < products.length; start += 100) {
    const batch = products.slice(start, start + 100);
    const ids = batch.map(product => product.id);
    const productIdByAsin = new Map(batch.map(product => [product.asin, product.id]));
    const asins = [...productIdByAsin.keys()];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await getSupabase().from('items')
        .select('id,product_id,sku,sold_on,sold_price,payout_amount,sales_channel')
        .in('product_id', ids).eq('is_accessory', false).not('sold_on', 'is', null)
        .order('sold_on', { ascending: false }).order('id').range(offset, offset + 499);
      if (error) throw error;
      const page = (data ?? []) as ProductSaleHistory[];
      histories.push(...page);
      if (page.length < 500) break;
    }
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await getSupabase().from('items')
        .select('id,asin,sku,sold_on,sold_price,payout_amount,sales_channel')
        .in('asin', asins).is('product_id', null).eq('is_accessory', false).not('sold_on', 'is', null)
        .order('sold_on', { ascending: false }).order('id').range(offset, offset + 499);
      if (error) throw error;
      const page = (data ?? []) as Array<Omit<ProductSaleHistory, 'product_id'> & { asin: string | null }>;
      histories.push(...page.flatMap(sale => {
        const productId = sale.asin ? productIdByAsin.get(sale.asin.trim()) : undefined;
        return productId ? [{ ...sale, product_id: productId }] : [];
      }));
      if (page.length < 500) break;
    }
  }
  return histories;
}

export type LedgerDisplayRow = LedgerRow & { 仕入先: string | null; 商品ID: string | null };

export async function fetchLedger(from: string, to: string): Promise<LedgerDisplayRow[]> {
  const { data, error } = await getSupabase()
    .from('v_antique_ledger')
    .select('*')
    .gte('取引年月日', from)
    .lte('取引年月日', to)
    .order('取引年月日');
  if (error) throw error;
  const references = new Map((await fetchPurchaseReferences()).map(row => [row.sku, row]));
  return ((data ?? []) as LedgerRow[]).map(row => {
    const reference = references.get(row.sku);
    return {
      ...row,
      仕入先: row.取引区分 === '買受' ? reference?.marketplace ?? null : null,
      商品ID: row.取引区分 === '買受' ? reference?.marketplace_item_id ?? null : null,
      取引記録リンク: row.取引区分 === '買受' ? reference?.marketplace_url ?? row.取引記録リンク : null,
    };
  });
}

/** 次に使う通番号（画面の初期値用）。同じロットに紐付けたいときは手で上書きする。 */
export async function nextLotSeq(): Promise<number> {
  const { data, error } = await getSupabase()
    .from('items').select('lot_seq').order('lot_seq', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return ((data as { lot_seq: number } | null)?.lot_seq ?? 0) + 1;
}

export interface ProductSaleSummary { product_id:string; history_count:number; amazon_count:number; amazon_average:number|null; amazon_stock?:number }
export async function fetchProductSaleSummaries(products:Pick<Product,'id'>[]):Promise<ProductSaleSummary[]> {
 const rows:ProductSaleSummary[]=[];
 for(let start=0;start<products.length;start+=100){
  const {data,error}=await getSupabase().rpc('product_sale_summaries',{p_product_ids:products.slice(start,start+100).map(p=>p.id)});
  if(error)throw error;rows.push(...(data??[]) as ProductSaleSummary[]);
 }
 return rows;
}

export type AmazonPayoutLine = {
  serial: string | null; product: string | null; sku: string | null; type: string | null; description: string | null;
  owner_code: string; owner_name: string | null; amount: number | null;
  /** 振込に失敗した回の分を、この回で受け取ったとき：失敗した回の申請日 */
  resent_from?: string | null;
};
export type AmazonPayout = {
  account: 'Amazon1' | 'Amazon2'; group_id: string; fund_transfer_status: string | null; fund_transfer_date: string | null;
  group_end: string | null; total: number | null; line_total: number; lines: AmazonPayoutLine[];
};
export type AmazonPayoutSummary = { owners: { code: string; name: string }[]; payouts: AmazonPayout[] };

export async function fetchAmazonPayoutSummary(): Promise<AmazonPayoutSummary> {
  try { return await readDashboardCached<AmazonPayoutSummary>('amazon_payout_summary'); }
  catch (cause) {
    throw new Error((cause as { code?: string })?.code === '42501' ? 'Amazonの振込は管理者だけが見られます。' : 'Amazonの振込を読み込めませんでした。時間をおいて再読み込みしてください。');
  }
}

/** 2026-12-23 カード会社の請求額（メールから取り込み）と、石嶋さんから受け取った振込。管理者だけ。 */
export interface CardPaymentInfo { bills: { card: string; date: string; amount: number | null }[]; transfers: { date: string; amount: number }[] }
export async function fetchCardPaymentInfo(): Promise<CardPaymentInfo> {
  const { data, error } = await getSupabase().rpc('read_card_payment_info');
  if (error) throw new Error(error.code === '42501' ? 'カードの請求額は管理者だけが見られます。' : 'カードの請求額を読み込めませんでした。');
  const value = (data ?? {}) as Partial<CardPaymentInfo>;
  return { bills: Array.isArray(value.bills) ? value.bills : [], transfers: Array.isArray(value.transfers) ? value.transfers : [] };
}

export type DashboardSellThrough = { from: string; to: string } & Record<DashboardScope, { items: number; sold: number }>;

/** はけ率：31〜60日前に仕入れた本体のうち、仕入れから30日以内に売れた割合（全体・担当者）。 */
export async function fetchDashboardSellThrough(fresh = false): Promise<DashboardSellThrough> {
  return readDashboardCached<DashboardSellThrough>('sell_through', {}, fresh);
}
