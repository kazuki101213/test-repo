// 2026-12-18 ユーザー指示：Amazonの返品が倉庫に戻ったら、確認なしで返送依頼まで自動で出す。
// 出せなかったら、管理者のやること「返送依頼」・納品担当者のやること「返送依頼お願いします。」に出す（state='manual'）。
// 定期実行（cron 'amazon-fba-removal-request'、20分おき）から呼ぶ。待ち行列は app.amazon_fba_removal_requests。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { amazonCredentials, AmazonAccountError, type AmazonAccountId } from '../_shared/amazonAccounts.ts';
import { quantityKind, readProcessingReport, removalFeed, type QuantityKind, type RemovalAddress } from './logic.ts';

const endpoint = 'https://sellingpartnerapi-fe.amazon.com';
const marketplace = 'A1VC38T7YXB528';
const feedType = 'POST_FLAT_FILE_FBA_CREATE_REMOVAL';
const hour = 3600000;
// 倉庫で在庫として数えられるまで待つ上限。返品レポートに載った時点で倉庫には届いている。
const inventoryWaitHours = 72;
// フィードの処理を待つ上限。
const feedWaitHours = 24;
const maxAttempts = 6;

type Job = {
  item_id: string; lease_id: string; account_id: AmazonAccountId; source_sku: string; merchant_order_id: string;
  state: 'waiting' | 'submitting' | 'submitted'; quantity_kind: QuantityKind | null; feed_id: string | null;
  attempts: number; created_at: string; submitted_at: string | null; address: RemovalAddress | null;
};
type Obj = Record<string, unknown>;
class AmazonError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

function database() {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false },
  });
}
type Database = ReturnType<typeof database>;

async function accessToken(accountId: AmazonAccountId): Promise<string> {
  const credentials = amazonCredentials(accountId);
  const response = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: credentials.refreshToken,
      client_id: credentials.clientId, client_secret: credentials.clientSecret,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || typeof value?.access_token !== 'string') throw new AmazonError('Amazonの認証に失敗しました');
  return value.access_token;
}

async function api(token: string, path: string, body?: Obj): Promise<Obj> {
  const response = await fetch(endpoint + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-amz-access-token': token, 'content-type': 'application/json', 'user-agent': 'BussanDelivery/1.0' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== 'object') {
    throw new AmazonError(response.status === 403 ? 'Amazonの権限がありません（403）'
      : response.status === 429 ? 'Amazonの取得制限です（429）' : `Amazonの応答がエラーです（HTTP ${response.status}）`, response.status);
  }
  return data as Obj;
}

function documentUrl(value: unknown) {
  const url = new URL(String(value));
  if (url.protocol !== 'https:' || !/(^|\.)amazonaws\.com$/.test(url.hostname)) throw new AmazonError('Amazonのフィード保存先を確認できません');
  return url.href;
}

async function update(db: Database, job: Job, action: string, extra: { detail?: string; feedId?: string; retryMinutes?: number; kind?: QuantityKind } = {}) {
  const { data, error } = await db.rpc('update_amazon_fba_removal_request', {
    p_item_id: job.item_id, p_lease_id: job.lease_id, p_action: action, p_detail: extra.detail ?? null,
    p_feed_id: extra.feedId ?? null, p_retry_minutes: extra.retryMinutes ?? null, p_quantity_kind: extra.kind ?? null,
  });
  if (error || data !== true) throw new Error('返送依頼の状態を保存できません');
}

const ageHours = (value: string | null) => value ? (Date.now() - Date.parse(value)) / hour : 0;

async function waiting(db: Database, job: Job, token: string) {
  if (!job.address) {
    await update(db, job, 'manual', { detail: '返送先の住所（納品担当者の請求書の設定）を確認できません' });
    return 'manual';
  }
  const params = new URLSearchParams({ granularityType: 'Marketplace', granularityId: marketplace, marketplaceIds: marketplace, sellerSkus: job.source_sku, details: 'true' });
  const inventory = await api(token, '/fba/inventory/v1/summaries?' + params);
  const kind = quantityKind((inventory.payload as Obj | undefined)?.inventorySummaries, job.source_sku);
  if (kind === 'ambiguous') {
    await update(db, job, 'manual', { detail: `Amazonの倉庫に同じSKUが2点以上、または販売可と販売不可の両方あります。どれを返送するか確かめてください（SKU ${job.source_sku}）` });
    return 'manual';
  }
  if (kind === 'none') {
    if (ageHours(job.created_at) > inventoryWaitHours) {
      await update(db, job, 'manual', { detail: `Amazonの倉庫の在庫に${inventoryWaitHours / 24}日たっても見つかりません（SKU ${job.source_sku}）` });
      return 'manual';
    }
    await update(db, job, 'wait', { detail: 'Amazonの倉庫で在庫として数えられるのを待っています', retryMinutes: 120 });
    return 'waiting';
  }
  const text = removalFeed(job.merchant_order_id, job.address, job.source_sku, kind);
  const contentType = 'text/tab-separated-values; charset=UTF-8';
  const doc = await api(token, '/feeds/2021-06-30/documents', { contentType });
  if (typeof doc.feedDocumentId !== 'string') throw new AmazonError('フィードの保存先を受け取れません');
  const upload = await fetch(documentUrl(doc.url), { method: 'PUT', headers: { 'content-type': contentType }, body: new TextEncoder().encode(text), signal: AbortSignal.timeout(20000) });
  if (!upload.ok) throw new AmazonError('返送依頼のフィードをアップロードできません');
  // ここから先で止まると、Amazonに届いたか分からない。送信中の印を付けてから送る。
  await update(db, job, 'submitting', { kind });
  let feed: Obj;
  try {
    feed = await api(token, '/feeds/2021-06-30/feeds', { feedType, marketplaceIds: [marketplace], inputFeedDocumentId: doc.feedDocumentId });
  } catch (error) {
    if (error instanceof AmazonError && error.status && error.status >= 400 && error.status < 500) {
      // Amazonが4xxで断った＝フィードは作られていない。待ちに戻す。
      // 5xxや通信の失敗は、作られたかどうか分からないので、二重に出さないよう人に確かめてもらう（Codex検証の指摘、2026-12-18）。
      await update(db, job, job.attempts + 1 >= maxAttempts ? 'manual' : 'unsubmitted', { detail: '返送依頼を送れません：' + error.message, retryMinutes: 60 });
      return job.attempts + 1 >= maxAttempts ? 'manual' : 'waiting';
    }
    await update(db, job, 'manual', { detail: `返送依頼の送信結果を確認できません。セラーセントラルで返送注文ID ${job.merchant_order_id} を確認してください` });
    return 'manual';
  }
  if (typeof feed.feedId !== 'string' || !feed.feedId) {
    await update(db, job, 'manual', { detail: `返送依頼の受付番号を確認できません。セラーセントラルで返送注文ID ${job.merchant_order_id} を確認してください` });
    return 'manual';
  }
  await update(db, job, 'submitted', { feedId: feed.feedId });
  return 'submitted';
}

async function submitted(db: Database, job: Job, token: string) {
  const feed = await api(token, '/feeds/2021-06-30/feeds/' + encodeURIComponent(job.feed_id ?? ''));
  if (feed.feedId !== job.feed_id || feed.feedType !== feedType) throw new AmazonError('フィードの内容が一致しません');
  const status = String(feed.processingStatus ?? '');
  if (status === 'IN_QUEUE' || status === 'IN_PROGRESS') {
    if (ageHours(job.submitted_at) > feedWaitHours) {
      await update(db, job, 'manual', { detail: `Amazonが返送依頼を${feedWaitHours}時間処理しません。セラーセントラルで返送注文ID ${job.merchant_order_id} を確認してください` });
      return 'manual';
    }
    await update(db, job, 'wait', { detail: 'Amazonの処理を待っています', retryMinutes: 15 });
    return 'submitted';
  }
  if (status !== 'DONE' || typeof feed.resultFeedDocumentId !== 'string') {
    await update(db, job, 'manual', { detail: `Amazonが返送依頼を処理できませんでした（${status || '状態不明'}）` });
    return 'manual';
  }
  const doc = await api(token, '/feeds/2021-06-30/documents/' + encodeURIComponent(feed.resultFeedDocumentId));
  const response = await fetch(documentUrl(doc.url), { signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.body) throw new AmazonError('返送依頼の処理結果を取得できません');
  const stream = doc.compressionAlgorithm === 'GZIP' ? response.body.pipeThrough(new DecompressionStream('gzip')) : response.body;
  const report = readProcessingReport(await new Response(stream).text());
  if (report.ok) {
    await update(db, job, 'done');
    return 'done';
  }
  await update(db, job, 'manual', { detail: 'Amazonが返送依頼を受け付けませんでした：' + (report.messages.join(' ／ ') || '理由不明').slice(0, 300) });
  return 'manual';
}

const respond = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ利用できます' });
  const cron = req.headers.get('x-amazon-cron-token');
  if (!cron || !/^[0-9a-f]{64}$/.test(cron)) return respond(401, { error: '定期更新の認証が必要です' });
  const db = database();
  const { data: verified, error: authError } = await db.rpc('verify_amazon_cron_token', { p_token: cron });
  if (authError || verified !== true) return respond(401, { error: '定期更新の認証に失敗しました' });
  const { data, error } = await db.rpc('claim_amazon_fba_removal_requests', { p_limit: 5 });
  if (error || !Array.isArray(data)) return respond(503, { error: '返送依頼の待ち行列を読み込めません' });
  const tokens = new Map<AmazonAccountId, Promise<string>>();
  const results = [];
  for (const job of data as Job[]) {
    try {
      if (job.state === 'submitting') {
        // 前回、送信の途中で止まった。二重に出さないよう、人に確かめてもらう。
        await update(db, job, 'manual', { detail: `前回の返送依頼の送信結果を確認できません。セラーセントラルで返送注文ID ${job.merchant_order_id} を確認してください` });
        results.push({ item_id: job.item_id, state: 'manual' });
        continue;
      }
      if (!tokens.has(job.account_id)) tokens.set(job.account_id, accessToken(job.account_id));
      const token = await tokens.get(job.account_id)!;
      const state = job.state === 'submitted' ? await submitted(db, job, token) : await waiting(db, job, token);
      results.push({ item_id: job.item_id, state });
    } catch (cause) {
      const message = cause instanceof AmazonError || cause instanceof AmazonAccountError ? cause.message : '返送依頼の処理中に通信エラーが発生しました';
      const giveUp = job.attempts + 1 >= maxAttempts;
      await update(db, job, giveUp ? 'manual' : 'retry', { detail: giveUp ? '返送依頼を自動で出せません：' + message : message, retryMinutes: 60 })
        .catch(() => undefined);
      results.push({ item_id: job.item_id, state: giveUp ? 'manual' : 'error', error: message });
    }
  }
  return respond(200, { processed: results.length, results });
}

if (import.meta.main) Deno.serve(handler);
