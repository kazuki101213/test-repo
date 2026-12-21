import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { candidates } from './reconcile.ts';
import { syncDispatchDates } from './dispatch.ts';
import { amazonAccountId, amazonAccounts, amazonCredentials, AmazonAccountError } from '../_shared/amazonAccounts.ts';

const marketplace = 'A1VC38T7YXB528';
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
class SafeError extends Error { constructor(public status: number, message: string) { super(message); } }
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const str = (v: unknown, max = 500): string | null => typeof v === 'string' ? v.slice(0, max) : null;
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const amount = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
type Breakdown = { label: string | null; amount: number | null; currency: string | null; children: Breakdown[] };
function breakdowns(v: unknown, depth = 0): Breakdown[] {
  if (depth > 8) throw new SafeError(502, 'Amazonの金額内訳が深すぎるため保存を中止しました。');
  return list(v).map(entry => { const b = obj(entry), a = obj(b.breakdownAmount); return { label: str(b.breakdownType), amount: amount(a.currencyAmount), currency: str(a.currencyCode, 3), children: breakdowns(b.breakdowns, depth + 1) }; });
}
export function normalizeTransaction(value: unknown, accountKey: string, fetchedAt: string) {
  const t = obj(value), a = obj(t.totalAmount);
  // Fail the entire page rather than silently losing financial records.
  if (typeof t.transactionId !== 'string' || !t.transactionId || t.transactionId.length > 500 || typeof t.postedDate !== 'string' || !Number.isFinite(Date.parse(t.postedDate))) throw new SafeError(502, 'Amazonの取引IDまたは日時が不正なため、このページは保存していません。');
  const market = obj(t.marketplaceDetails).marketplaceId;
  if (market && market !== marketplace) throw new SafeError(502, '対象外マーケットプレイスの応答のため保存を中止しました。');
  const payment = list(t.contexts).map(obj).find(c => c.contextType === 'PaymentsContext');
  return {
    account_key: accountKey, marketplace_id: marketplace, transaction_id: t.transactionId,
    posted_at: new Date(t.postedDate).toISOString(), transaction_type: str(t.transactionType), status: str(t.transactionStatus),
    description: str(t.description, 2000), amount: amount(a.currencyAmount), currency: str(a.currencyCode, 3),
    order_id: str(list(t.relatedIdentifiers).map(obj).find(i => i.relatedIdentifierName === 'ORDER_ID')?.relatedIdentifierValue),
    payment_date: typeof payment?.paymentDate === 'string' && Number.isFinite(Date.parse(payment.paymentDate)) ? new Date(payment.paymentDate).toISOString() : null,
    breakdowns: breakdowns(t.breakdowns),
    item_breakdowns: list(t.items).map(item => {
      const entry = obj(item), product = list(entry.contexts).map(obj).find(c => c.contextType === 'ProductContext');
      const total = obj(entry.totalAmount);
      return { breakdowns: breakdowns(entry.breakdowns), sku: str(product?.sku), asin: str(product?.asin, 20),
        quantity: amount(product?.quantityShipped), amount: amount(total.currencyAmount), currency: str(total.currencyCode, 3) };
    }),
    fetched_at: fetchedAt,
  };
}
export function dateRange(body: Obj, now = Date.now()) {
  if (typeof body.postedAfter !== 'string' || typeof body.postedBefore !== 'string') throw new SafeError(400, '取得期間を指定してください。');
  const after = Date.parse(body.postedAfter), before = Date.parse(body.postedBefore);
  if (!Number.isFinite(after) || !Number.isFinite(before) || before <= after || before - after > 180 * 86400000 || before > now - 120000) throw new SafeError(400, '期間は180日以内、終了は現在より2分以上前で指定してください。');
  return { postedAfter: new Date(after).toISOString(), postedBefore: new Date(before).toISOString() };
}

async function sellerAccountKey(sellerId: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sellerId));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

const paymentDescriptions: Record<string, string> = {
  FBAPostInboundTransportation: 'FBA納品送料',
  Subscription: '月額利用料',
  DebtPayment: '残高不足分の精算',
};
const paymentKinds: Record<string, string> = {
  ServiceFee: 'サービス料金', Shipment: '注文に対する支払い',
  Refund: '注文の返金', DebtRecovery: 'Amazonへの支払い',
  'サービス料金 - 取り消し': '請求の取消', 'サービス料金 - 訂正': '訂正後の請求',
};
const inventoryRefundTypes = ['inventory reimbursement', 'inventoryreimbursement', 'fba inventory reimbursement', 'fbainventoryreimbursement', 'fba_inventory_reimbursement', '在庫の払い戻し', '在庫払い戻し'];
const isRefundType = (type: string) => type === 'refund' || type === '返金';
// 2026-12-21：Finances API は倉庫での紛失・破損の払い戻しを「Adjustment」で返し、種類は description や内訳の名前に入ることがある。
// DBの app.amazon_is_adjustment_reimbursement と同じ決まり。取り消し（clawback）は含めない。マイナスはDB側で確認に回す。
const adjustmentReimbursementNames = new Set(['warehousedamage', 'warehouselost', 'missingfrominbound', 'removalorderlost', 'removalorderdamaged', 'inboundcarrierdamage', 'damagedatamazonfulfillmentcenter', 'lostatamazonfulfillmentcenter']);
function breakdownLabels(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 10) return out;
  for (const entry of list(value)) {
    const b = obj(entry);
    if (typeof b.label === 'string') out.push(b.label);
    breakdownLabels(b.children, out, depth + 1);
    breakdownLabels(b.breakdowns, out, depth + 1);
  }
  return out;
}
export function isAdjustmentReimbursement(row: Obj) {
  if (String(row.transaction_type ?? '').trim().toLowerCase() !== 'adjustment') return false;
  const keys = [row.description, ...breakdownLabels(row.breakdowns), ...breakdownLabels(row.item_breakdowns)]
    .map(name => String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter(k => k !== '');
  // 取り消し（clawback）がどこかに1つでも入っていれば、取引全体を対象外にする。
  if (keys.some(k => k.includes('clawback'))) return false;
  return keys.some(k => k.includes('reimbursement') || adjustmentReimbursementNames.has(k));
}

// 2026-12-04 ユーザー指示：Amazonで買った配送ラベル代も経費（配送費）にする。
const isExpenseFee = (row: Obj) => row.transaction_type === 'ServiceFee'
  || (row.transaction_type === 'ShippingService' && row.description === 'LabmanLabelPurchase');
type PaymentAccount = ReturnType<typeof amazonAccounts>[number];
function paymentReflection(row: Obj, account: PaymentAccount | undefined) {
  if (row.transaction_type === 'DebtRecovery' && row.description === 'DebtPayment') return 'settlement';
  if (account && isExpenseFee(row) && row.currency === 'JPY'
    && ['RELEASED', 'DEFERRED_RELEASED'].includes(String(row.status))
    && Number.isSafeInteger(row.amount) && Number(row.amount) < 0) return 'expense';
  if (account?.configured && row.transaction_type === 'Shipment' && row.status === 'RELEASED') return 'sale';
  const type = String(row.transaction_type ?? '').trim().toLowerCase();
  if (account?.configured && ['RELEASED', '支払い実行済み'].includes(String(row.status))
    && (isRefundType(type) || inventoryRefundTypes.includes(type) || isAdjustmentReimbursement(row))) return 'refund';
  return null;
}

function unreflectedPayment(row: Obj, accounts: Map<string, PaymentAccount>) {
  const accountKey = String(row.account_key);
  const legacyAccount = /^amzn([12])\./.exec(accountKey)?.[1];
  const configuredAccount = accounts.get(accountKey);
  const account = configuredAccount?.label ?? (legacyAccount ? 'Amazon' + legacyAccount : 'アカウント不明');
  const type = String(row.transaction_type ?? '');
  const description = String(row.description ?? '').trim().replace(/[：:]$/, '');
  const kind = Object.hasOwn(paymentKinds, type) ? paymentKinds[type] : type || '区分不明';
  return {
    id: (account === 'アカウント不明' ? accountKey : account) + ':' + row.transaction_id,
    date: row.transaction_day, account,
    description: (Object.hasOwn(paymentDescriptions, description) ? paymentDescriptions[description] : description) || kind,
    kind, partiallyReflected: row.partially_reflected === true, canReflect: paymentReflection(row, configuredAccount) !== null,
    amount: typeof row.amount === 'number' ? Math.abs(row.amount) : null, currency: row.currency,
  };
}

export async function handler(req: Request): Promise<Response> {
  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ利用できます。' });
  try {
    const body = obj(await req.json().catch(() => null));
    const cronToken = req.headers.get('x-amazon-cron-token');
    const scheduled = cronToken !== null;
    const authorization = req.headers.get('authorization') ?? '';
    const sb = scheduled
      ? createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' } })
      : createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
      });
    let actorId: string;
    if (scheduled) {
      const { data: authorized, error: cronError } = await sb.rpc('verify_amazon_cron_token', { p_token: cronToken });
      if (cronError || authorized !== true) throw new SafeError(401, '定期更新の認証に失敗しました。');
      const { data: adminStaff, error: staffError } = await sb.from('staff').select('id').eq('role', 'admin').eq('is_active', true).limit(1).maybeSingle();
      if (staffError || !adminStaff) throw new SafeError(503, '管理者を確認できません。');
      const { data: adminProfile, error: profileError } = await sb.from('profiles').select('user_id').eq('staff_id', adminStaff.id).limit(1).maybeSingle();
      if (profileError || !adminProfile) throw new SafeError(503, '管理者の利用者情報を確認できません。');
      actorId = adminProfile.user_id;
    } else {
      if (!/^Bearer\s+\S+$/i.test(authorization)) throw new SafeError(401, 'ログインが必要です。');
      const { data: user, error: authError } = await sb.auth.getUser(authorization.replace(/^Bearer\s+/i, ''));
      if (authError || !user.user) throw new SafeError(401, 'ログインが無効です。再ログインしてください。');
      const { data: admin, error: roleError } = await sb.rpc('is_admin');
      if (roleError) throw new SafeError(503, '管理者権限を確認できません。');
      if (admin !== true) throw new SafeError(403, 'ペイメントは管理者のみ利用できます。');
      actorId = user.user.id;
    }
    if (!['accounts', 'identity', 'history', 'sync', 'reconcile', 'daily', 'diagnose', 'dispatch-dates', 'service-fees', 'unreflected', 'review-payment'].includes(String(body.action))) throw new SafeError(400, '操作の指定が不正です。');
    if (body.action === 'accounts') return respond(200, { accounts: amazonAccounts() });
    if (body.action === 'unreflected' || body.action === 'review-payment') {
      const reader = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
        db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false },
      });
      const payments = reader.from('v_amazon_unreflected_payments')
        .select('account_key,transaction_id,transaction_day,transaction_type,description,amount,currency,partially_reflected,status');
      const accounts = new Map<string, PaymentAccount>();
      for (const account of amazonAccounts()) {
        try {
          const { sellerId } = amazonCredentials(account.id, false);
          accounts.set(await sellerAccountKey(sellerId), account);
        } catch (error) {
          if (!(error instanceof AmazonAccountError)) throw error;
        }
      }
      if (body.action === 'unreflected') {
        const offset = body.offset ?? 0;
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
          throw new SafeError(400, '明細のページ指定が不正です。');
        }
        const { data, error } = await payments.order('posted_at', { ascending: false }).order('account_key').order('transaction_id').range(offset, offset + 499);
        if (error) throw new SafeError(503, 'Amazonの未反映分を読み込めません。');
        return respond(200, { rows: data.map(row => unreflectedPayment(row, accounts)) });
      }
      if (scheduled) throw new SafeError(403, '管理アプリから操作してください。');
      const { paymentId, decision } = body;
      if (typeof paymentId !== 'string' || paymentId.length > 570 || paymentId.indexOf(':') <= 0
        || (decision !== 'reflect' && decision !== 'delete')) throw new SafeError(400, '明細と操作を指定してください。');
      const transactionId = paymentId.slice(paymentId.indexOf(':') + 1);
      const { data, error } = await payments.eq('transaction_id', transactionId);
      if (error) throw new SafeError(503, 'Amazonの明細を確認できませんでした。');
      const matches = data.filter(row => unreflectedPayment(row, accounts).id === paymentId);
      if (matches.length !== 1) throw new SafeError(409, '対象の明細を確認できませんでした。画面を再読み込みしてください。');
      const [row] = matches;
      const account = accounts.get(row.account_key);
      const reflection = paymentReflection(row, account);
      if (decision === 'reflect' && reflection === 'settlement' && account) {
        // 2026-12-04 ユーザー指示：Amazon2の精算（登録カードからの引き落とし）を反映したら、元の手数料の支払い方法をアメックスカードにする。
        // 精算済みの記録と支払い方法の変更は、DBの1つの処理で行う。
        const { data: changed, error: settleError } = await reader.rpc('confirm_amazon_debt_settlement', {
          p_account: row.account_key, p_marketplace: marketplace, p_transaction: transactionId,
          p_account_label: account.label, p_actor: actorId,
        });
        if (settleError) throw new SafeError(503, '明細を更新できませんでした。');
        return Number(changed ?? 0)
          ? respond(200, { message: 'Amazon残高の精算として確認し、元の手数料の支払い方法をアメックスカードにしました。', removed: true, expenseChanged: true })
          : respond(200, { message: 'Amazon残高の精算として確認しました。', removed: true });
      }
      if (decision === 'delete' || reflection === 'settlement') {
        const { error: saveError } = await reader.from('amazon_payment_review_resolutions').upsert({
          account_key: row.account_key, marketplace_id: marketplace, transaction_id: transactionId,
          resolution: decision === 'delete' ? 'dismissed' : 'settlement_confirmed', resolved_by: actorId,
        }, { onConflict: 'account_key,marketplace_id,transaction_id', ignoreDuplicates: true });
        if (saveError) throw new SafeError(503, '明細を更新できませんでした。');
        return respond(200, { message: decision === 'delete' ? '未反映分から削除しました。' : 'Amazon残高の精算として確認しました。', removed: true });
      }
      if (reflection === 'expense' && account) {
        const { data: result, error: saveError } = await reader.rpc('apply_amazon_service_fee_expenses', {
          p_account: row.account_key, p_marketplace: marketplace, p_transactions: [transactionId], p_account_label: account.label,
        });
        if (saveError) throw new SafeError(503, 'サービス料金を経費に反映できませんでした。');
        if (!(result?.created || result?.matched || result?.linked)) throw new SafeError(409, 'サービス料金の金額または計上先を確認してください。');
        return respond(200, { message: 'サービス料金を経費に反映しました。', removed: true, expenseChanged: true });
      }
      if ((reflection === 'sale' || reflection === 'refund') && account) {
        const response = await handler(new Request(req.url, {
          method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reconcile', accountId: account.id, transactionId }),
        }));
        if (!response.ok) return response;
        const { results } = await response.json();
        const review = results.find((result: Obj) => result.status === 'review');
        const applied = results.some((result: Obj) => result.status === 'applied' || result.status === 'unchanged');
        if (!applied) throw new SafeError(409, review?.reason ?? '照合先を確認できませんでした。');
        return respond(200, { message: review ? '照合できた分を反映しました。残り：' + review.reason : '照合できた明細を反映しました。' });
      }
      throw new SafeError(409, 'この区分の自動反映先は設定されていません。');
    }
    const accountId = amazonAccountId(body.accountId);
    if (body.action === 'identity') {
      if (!scheduled) throw new SafeError(403, '出品者IDの確認はサービス認証が必要です。');
      return respond(200, { accountId, sellerId: amazonCredentials(accountId, false).sellerId });
    }
    if (body.action === 'daily' && body.accountId === undefined) {
      if (!scheduled) throw new SafeError(403, '定期更新からのみ実行できます。');
      const configured = amazonAccounts().filter(account => account.hasConfiguration);
      const targets = configured.length ? configured : [{ id: 'amazon-1', label: 'Amazon1' }];
      const results = [];
      for (const account of targets) {
        try {
          const response = await handler(new Request(req.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-amazon-cron-token': cronToken! }, body: JSON.stringify({ action: 'daily', accountId: account.id }) }));
          const result = await response.json();
          results.push({ accountId: account.id, label: account.label, ok: response.ok, ...result });
        } catch {
          results.push({ accountId: account.id, label: account.label, ok: false, error: 'Amazonの定期更新に失敗しました。' });
        }
      }
      const succeeded = results.filter(result => result.ok).length;
      return respond(succeeded === results.length ? 200 : succeeded ? 207 : 503, { accounts: results });
    }
    if (body.action === 'daily') {
      if (!scheduled) throw new SafeError(403, '定期更新からのみ実行できます。');
      const now = Date.now();
      const range = { postedAfter: new Date(now - 7 * 86400000).toISOString(), postedBefore: new Date(now - 180000).toISOString() };
      const call = async (action: string, extra: Obj = {}) => {
        const response = await handler(new Request(req.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-amazon-cron-token': cronToken! }, body: JSON.stringify({ action, accountId, ...range, ...extra }) }));
        const result = await response.json();
        if (!response.ok) throw new SafeError(response.status, result.error || '定期更新に失敗しました。');
        return result;
      };
      let nextToken: string | undefined, saved = 0, applied = 0, reviewed = 0, processed = 0;
      let dispatch: unknown;
      const seen = new Set<string>();
      do {
        const page = await call('sync', nextToken ? { nextToken } : { dispatch: true });
        if (!nextToken) dispatch = page.dispatch;
        saved += page.saved;
        nextToken = page.nextToken;
        if (nextToken && seen.has(nextToken)) throw new SafeError(502, 'Amazonのページ情報が重複しました。');
        if (nextToken) { seen.add(nextToken); await new Promise(resolve => setTimeout(resolve, 2100)); }
      } while (nextToken);
      let offset = 0, more = true;
      while (more) {
        const history = await call('history', { offset });
        more = history.hasMore; offset += 100;
        for (const row of history.rows as { transaction_id: string }[]) {
          const match = await call('reconcile', { transactionId: row.transaction_id });
          processed++;
          for (const result of match.results as { status: string }[]) {
            if (result.status === 'applied') applied++;
            if (result.status === 'review') reviewed++;
          }
          await new Promise(resolve => setTimeout(resolve, 2100));
        }
      }
      return respond(200, { saved, processed, applied, reviewed, dispatch });
    }
    if (body.action === 'diagnose' && !scheduled) throw new SafeError(403, '診断は定期更新の認証からのみ実行できます。');
    if (body.action === 'dispatch-dates' && !scheduled) throw new SafeError(403, '出荷日の同期は定期更新の認証からのみ実行できます。');
    const range = body.action === 'diagnose' || body.action === 'dispatch-dates'
      || (body.action === 'reconcile' && body.postedAfter === undefined && body.postedBefore === undefined)
      ? { postedAfter: new Date(Date.now() - 4 * 86400000).toISOString(), postedBefore: new Date(Date.now() - 180000).toISOString() }
      : dateRange(body);
    const credentials = amazonCredentials(accountId, body.action !== 'history');
    const seller = credentials.sellerId;
    // Separate histories by seller without persisting the credential itself.
    const accountKey = await sellerAccountKey(seller);
    if (body.action === 'history') {
      const offset = body.offset ?? 0;
      if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > 1000000) throw new SafeError(400, '履歴のページ指定が不正です。');
      const { data, error } = await sb.from('amazon_payment_transactions')
        .select('transaction_id,posted_at,transaction_type,status,description,amount,currency,order_id,payment_date,breakdowns,item_breakdowns,fetched_at')
        .eq('account_key', accountKey).eq('marketplace_id', marketplace).gte('posted_at', range.postedAfter).lt('posted_at', range.postedBefore)
        .order('posted_at', { ascending: false }).order('transaction_id').range(Number(offset), Number(offset) + 100);
      if (error) throw new SafeError(503, '保存済み履歴を読み込めません。保存先の設定を確認してください。');
      return respond(200, { rows: data.slice(0, 100), hasMore: data.length > 100 });
    }
    if (body.nextToken !== undefined && (typeof body.nextToken !== 'string' || !body.nextToken || body.nextToken.length > 10000)) throw new SafeError(400, 'ページ指定が不正です。');
    const lwa = await fetch('https://api.amazon.com/auth/o2/token', {
      method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: credentials.clientId, client_secret: credentials.clientSecret, refresh_token: credentials.refreshToken }),
    });
    if (!lwa.ok) {
      const failure = await lwa.json().catch(() => null);
      const hint = failure?.error === 'invalid_client' ? 'Client IDとClient Secretを確認してください。' : failure?.error === 'invalid_grant' ? 'アプリを再認可しRefresh Tokenを更新してください。' : 'Amazon認証設定を確認してください。';
      throw new SafeError(502, `Amazon LWA認証エラー（HTTP ${lwa.status}）。${hint}`);
    }
    const token = await lwa.json();
    if (typeof token.access_token !== 'string' || !token.access_token) throw new SafeError(502, 'Amazon LWAの応答が不正です。');
    if (body.action === 'dispatch-dates') {
      try {
        return respond(200, await syncDispatchDates({ db: sb, accountId, token: token.access_token }));
      } catch (error) {
        throw new SafeError(502, error instanceof Error ? error.message : 'Amazon自己発送の出荷日を更新できません。');
      }
    }
    if (body.action === 'diagnose') {
      const commonHeaders = { 'x-amz-access-token': token.access_token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'user-agent': 'BussanAdmin/1.0 (Language=TypeScript; Platform=Supabase)' };
      const sellerResponse = await fetch('https://sellingpartnerapi-fe.amazon.com/sellers/v1/marketplaceParticipations', { headers: commonHeaders, signal: AbortSignal.timeout(20000) });
      const sellerBody = await sellerResponse.json().catch(() => null);
      const otherRegions = await Promise.all(['na', 'eu'].map(async region => {
        const response = await fetch(`https://sellingpartnerapi-${region}.amazon.com/sellers/v1/marketplaceParticipations`, { headers: commonHeaders, signal: AbortSignal.timeout(20000) });
        const payload = await response.json().catch(() => null);
        return { region, status: response.status, code: str(list(obj(payload).errors).map(obj)[0]?.code, 80) };
      }));
      const financeParams = new URLSearchParams({ ...range, marketplaceId: marketplace });
      const financeResponse = await fetch(`https://sellingpartnerapi-fe.amazon.com/finances/2024-06-19/transactions?${financeParams}`, { headers: commonHeaders, signal: AbortSignal.timeout(20000) });
      const financeBody = await financeResponse.json().catch(() => null);
      const orderParams = new URLSearchParams({ createdAfter: range.postedAfter, createdBefore: range.postedBefore, marketplaceIds: marketplace, includedData: 'PROCEEDS', maxResultsPerPage: '1' });
      const listingParams = new URLSearchParams({ marketplaceIds: marketplace, includedData: 'summaries', pageSize: '1' });
      // Fixed, non-PII read probes. A failed probe must not discard the others.
      const probe = (url: string) => fetch(url, { headers: commonHeaders, signal: AbortSignal.timeout(20000) }).catch(() => new Response('{}', { status: 599 }));
      const [inventoryResponse, financeLegacyResponse, listingsResponse, ordersResponse] = await Promise.all([
        fetch(`https://sellingpartnerapi-fe.amazon.com/fba/inventory/v1/summaries?granularityType=Marketplace&granularityId=${encodeURIComponent(marketplace)}&marketplaceIds=${encodeURIComponent(marketplace)}`, { headers: commonHeaders, signal: AbortSignal.timeout(20000) }),
        fetch('https://sellingpartnerapi-fe.amazon.com/finances/v0/financialEventGroups?MaxResultsPerPage=1', { headers: commonHeaders, signal: AbortSignal.timeout(20000) }),
        probe(`https://sellingpartnerapi-fe.amazon.com/listings/2021-08-01/items/${encodeURIComponent(seller)}?${listingParams}`),
        probe(`https://sellingpartnerapi-fe.amazon.com/orders/2026-01-01/orders?${orderParams}`),
      ]);
      const inventoryBody = await inventoryResponse.json().catch(() => null);
      const financeLegacyBody = await financeLegacyResponse.json().catch(() => null);
      const listingsBody = await listingsResponse.json().catch(() => null);
      const ordersBody = await ordersResponse.json().catch(() => null);
      const orders = list(obj(ordersBody).orders);
      const firstOrderId = str(obj(orders[0]).orderId);
      let orderLookupStatus: number | null = null;
      let orderLookupShape: boolean | null = null;
      if (ordersResponse.ok && firstOrderId && /^\d{3}-\d{7}-\d{7}$/.test(firstOrderId)) {
        const lookup = await probe(`https://sellingpartnerapi-fe.amazon.com/orders/2026-01-01/orders/${encodeURIComponent(firstOrderId)}?includedData=PROCEEDS`);
        orderLookupStatus = lookup.status;
        const lookupBody = await lookup.json().catch(() => null);
        orderLookupShape = lookup.ok && obj(obj(lookupBody).order).orderId === firstOrderId && Array.isArray(obj(obj(lookupBody).order).orderItems);
      }
      const detailClass = (body: unknown) => {
        const detail = str(list(obj(body).errors).map(obj)[0]?.details, 500);
        if (detail === 'The LWA secret token you provided has expired.') return 'client_secret_expired';
        if (detail === 'Access token is missing in the request header.') return 'access_token_missing';
        if (detail === 'The access token you provided has expired.') return 'access_token_expired';
        return detail ? 'other_detail' : 'no_detail';
      };
      return respond(200, {
        lwa: 'ok', sellerStatus: sellerResponse.status, financeStatus: financeResponse.status, otherRegions,
        inventoryStatus: inventoryResponse.status, financeLegacyStatus: financeLegacyResponse.status,
        listingsStatus: listingsResponse.status, ordersStatus: ordersResponse.status, orderLookupStatus, orderLookupShape,
        orderSampleCount: ordersResponse.ok ? orders.length : null,
        listingsRequestId: str(listingsResponse.headers.get('x-amzn-requestid'), 100),
        ordersRequestId: str(ordersResponse.headers.get('x-amzn-requestid'), 100),
        listingsCode: str(list(obj(listingsBody).errors).map(obj)[0]?.code, 80),
        ordersCode: str(list(obj(ordersBody).errors).map(obj)[0]?.code, 80),
        sellerRequestId: str(sellerResponse.headers.get('x-amzn-requestid'), 100),
        financeRequestId: str(financeResponse.headers.get('x-amzn-requestid'), 100),
        inventoryRequestId: str(inventoryResponse.headers.get('x-amzn-requestid'), 100),
        financeLegacyRequestId: str(financeLegacyResponse.headers.get('x-amzn-requestid'), 100),
        sellerMessage: str(list(obj(sellerBody).errors).map(obj)[0]?.message, 200),
        financeMessage: str(list(obj(financeBody).errors).map(obj)[0]?.message, 200),
        inventoryMessage: str(list(obj(inventoryBody).errors).map(obj)[0]?.message, 200),
        financeLegacyMessage: str(list(obj(financeLegacyBody).errors).map(obj)[0]?.message, 200),
        jpMarketplace: list(obj(sellerBody).payload).some(p => obj(obj(p).marketplace).id === marketplace),
        sellerCode: str(list(obj(sellerBody).errors).map(obj)[0]?.code, 80),
        financeCode: str(list(obj(financeBody).errors).map(obj)[0]?.code, 80),
        sellerDetail: detailClass(sellerBody), financeDetail: detailClass(financeBody),
      });
    }
    if (body.action === 'reconcile') {
      if (typeof body.transactionId !== 'string' || !body.transactionId || body.transactionId.length > 500) throw new SafeError(400, '取引IDを指定してください。');
      const { data: transaction, error: readError } = await sb.from('amazon_payment_transactions').select('*')
        .eq('account_key', accountKey).eq('marketplace_id', marketplace).eq('transaction_id', body.transactionId).maybeSingle();
      if (readError) throw new SafeError(503, '照合する履歴を読み込めません。');
      if (!transaction) throw new SafeError(404, '先にAmazonの販売情報を取得してください。');
      const normalizedType = String(transaction.transaction_type ?? '').trim().toLowerCase();
      const isInventoryReimbursement = inventoryRefundTypes.includes(normalizedType) || isAdjustmentReimbursement(transaction);
      const isRefund = isRefundType(normalizedType);
      if (isInventoryReimbursement || isRefund) {
        if (!['RELEASED', '支払い実行済み'].includes(String(transaction.status))) {
          return respond(200, { results: [{ sku: '—', status: 'review', reason: '金額が確定していない取引のため反映しません。' }] });
        }
        const writer = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false } });
        const skus = [...new Set(list(transaction.item_breakdowns).map(obj).map(item => item.sku).filter((sku): sku is string => typeof sku === 'string' && sku.length > 0))];
        if (!skus.length) return respond(200, { results: [{ sku: '—', status: 'review', reason: '取引にSKU別の金額情報がありません。' }] });
        const results = [];
        for (const sku of skus) {
          const { data: result, error } = await writer.rpc('apply_amazon_refund', {
            p_account: accountKey, p_transaction: transaction.transaction_id, p_sku: sku, p_actor: actorId,
          });
          if (error) throw new SafeError(503, 'Amazonの返金情報を在庫へ反映できませんでした。再照合できます。');
          results.push({ sku, ...result });
        }
        return respond(200, { results });
      }
      if (transaction.transaction_type !== 'Shipment' || transaction.status !== 'RELEASED') {
        return respond(200, { results: candidates(transaction, null).results });
      }
      if (typeof transaction.order_id !== 'string' || !/^\d{3}-\d{7}-\d{7}$/.test(transaction.order_id)) {
        return respond(200, { results: [{ sku: '—', status: 'review', reason: 'Amazon注文IDがありません。' }] });
      }
      // Only request non-PII product/order data. Financial posting dates are NOT sale dates.
      const response = await fetch(`https://sellingpartnerapi-fe.amazon.com/orders/2026-01-01/orders/${encodeURIComponent(transaction.order_id)}?includedData=PROCEEDS`, {
        headers: { 'x-amz-access-token': token.access_token, 'user-agent': 'BussanAdmin/1.0' }, signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new SafeError(502, `Amazon注文情報の取得エラー（HTTP ${response.status}）。注文情報の取得権限・アプリ認可を確認してください。販売日は推測して登録していません。`);
      const data = await response.json();
      const { sales, results } = candidates(transaction, data.order);
      const writer = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false } });
      for (const sale of sales) {
        const { data: result, error } = await writer.rpc('apply_amazon_sale', {
          p_account: accountKey, p_transaction: transaction.transaction_id, p_sku: sale.sku, p_asin: sale.asin,
          p_sold_on: sale.soldOn, p_price: sale.price, p_payout: sale.payout, p_actor: actorId,
        });
        if (error) throw new SafeError(503, '在庫への反映に失敗しました。途中まで反映された分は重複せず、再実行できます。');
        results.push({ sku: sale.sku, ...result });
      }
      return respond(200, { results });
    }
    const dispatch = scheduled && body.action === 'sync' && body.dispatch === true && !body.nextToken
      ? await syncDispatchDates({ db: sb, accountId, token: token.access_token }).catch((error: unknown) => ({
        error: error instanceof Error ? error.message : 'Amazon自己発送の出荷日を更新できません。',
      })) : undefined;
    const params = new URLSearchParams({ ...range, marketplaceId: marketplace });
    if (body.nextToken) params.set('nextToken', String(body.nextToken));
    const response = await fetch(`https://sellingpartnerapi-fe.amazon.com/finances/2024-06-19/transactions?${params}`, {
      headers: { 'x-amz-access-token': token.access_token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'user-agent': 'BussanAdmin/1.0 (Language=TypeScript; Platform=Supabase)' }, signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null), code = failure?.errors?.[0]?.code;
      const safeCode = ['Unauthorized', 'AccessDenied', 'InvalidInput', 'QuotaExceeded'].includes(code) ? ` / ${code}` : '';
      const id = response.headers.get('x-amzn-requestid') ?? '';
      const reference = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? ` 問い合わせID: ${id}` : '';
      const hint = response.status === 403 ? '出品者用「財務会計」ロールと、ロール追加後のアプリ再認可を確認してください。' : response.status === 429 ? '取得制限です。時間をおいて再試行してください。' : 'Amazonの設定・稼働状況を確認してください。';
      throw new SafeError(502, `Amazon Finances APIエラー（HTTP ${response.status}${safeCode}）。${hint}${reference}`);
    }
    const responseBody = await response.json();
    if (!responseBody?.payload || (responseBody.payload.transactions != null && !Array.isArray(responseBody.payload.transactions))) throw new SafeError(502, 'Amazon Financesの応答が不正です。');
    const nextToken = responseBody.payload.nextToken;
    if (nextToken != null && (typeof nextToken !== 'string' || nextToken.length > 10000)) throw new SafeError(502, 'Amazonのページ情報が不正です。');
    const fetchedAt = new Date().toISOString();
    const serviceFees = body.action === 'service-fees';
    const transactions = list(responseBody.payload.transactions);
    const eligible = serviceFees ? transactions.filter(value => {
      const transaction = obj(value);
      return ['RELEASED', 'DEFERRED_RELEASED'].includes(String(transaction.transactionStatus));
    }) : transactions;
    const records = eligible.map(t => normalizeTransaction(t, accountKey, fetchedAt));
    const unique = [...new Map(records.map(r => [r.transaction_id, r])).values()];
    let expenses;
    if (unique.length) {
      // Only the authenticated administrator can reach this trusted write path.
      const writer = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false } });
      const { error } = await writer.from('amazon_payment_transactions').upsert(unique, { onConflict: 'account_key,marketplace_id,transaction_id' });
      if (error) throw new SafeError(503, 'Amazonから取得できましたが、履歴の保存に失敗しました。同じ期間で再試行できます。');
      const feeTransactions = serviceFees ? unique.filter(t => isExpenseFee(t)) : [];
      if (feeTransactions.length) {
        const { data, error: expenseError } = await writer.rpc('apply_amazon_service_fee_expenses', {
          p_account: accountKey, p_marketplace: marketplace,
          p_transactions: feeTransactions.map(transaction => transaction.transaction_id),
          p_account_label: accountId === 'amazon-2' ? 'Amazon2' : 'Amazon1',
        });
        if (expenseError) throw new SafeError(503, 'Amazonサービス料金を経費に登録できませんでした。同じページで再試行できます。');
        expenses = data;
      }
    }
    // 2026-12-04 ユーザー指示：Amazon2の残高不足分の精算は、週1回の取り込みで自動処理する（元の手数料をアメックスカード払いにして精算済みに）。
    if (serviceFees && accountId === 'amazon-2') {
      const writer = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false } });
      const { error: settleError } = await writer.rpc('auto_confirm_amazon_debt_settlements', {
        p_account: accountKey, p_marketplace: marketplace, p_account_label: 'Amazon2', p_actor: actorId,
      });
      if (settleError) throw new SafeError(503, 'Amazonの残高不足分の精算を処理できませんでした。同じページで再試行できます。');
    }
    if (serviceFees) return respond(200, {
      expenses: expenses ?? { created: 0, matched: 0, linked: 0, zero: 0, review: 0 },
      nextToken: nextToken || undefined,
    });
    return respond(200, { saved: unique.length, nextToken: nextToken || undefined, fetchedAt, ...range, dispatch });
  } catch (e) {
    return respond(e instanceof SafeError || e instanceof AmazonAccountError ? e.status : 502, { error: e instanceof SafeError || e instanceof AmazonAccountError ? e.message : '外部サービスとの通信に失敗しました。時間をおいて再試行してください。' });
  }
}
if (import.meta.main) Deno.serve(handler);
