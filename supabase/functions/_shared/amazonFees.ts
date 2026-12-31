// 振込想定金額 ＝ 売値 − Amazonの手数料（SP-APIの手数料見積もり） − 500円。
// 商品リストの登録時・毎日の照合（amazon-catalog-estimate）と同じ式。売れた時・価格を変えた時の取り直しで使う。
const marketplace = 'A1VC38T7YXB528';
const endpoint = 'https://sellingpartnerapi-fe.amazon.com';

export type FeeBody = { payload?: { FeesEstimateResult?: {
  Status?: string;
  FeesEstimate?: { TotalFeesEstimate?: { Amount?: number; CurrencyCode?: string } };
} } };
export type FeeQuery = { asin: string; sku?: string | null; price: number; fba: boolean };
type Sleep = (ms: number) => Promise<unknown>;
const wait: Sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function payoutFromFees(price: number, body: FeeBody | null): number | null {
  const result = body?.payload?.FeesEstimateResult;
  const fee = result?.FeesEstimate?.TotalFeesEstimate;
  if (result?.Status !== 'Success' || fee?.CurrencyCode !== 'JPY' || typeof fee.Amount !== 'number'
    || !Number.isFinite(fee.Amount) || fee.Amount < 0) return null;
  return Math.max(0, Math.floor(price - fee.Amount - 500));
}

/** 出品SKUで見積もり、だめならASINで見積もる。どちらも取れなければ null（例外は出さない）。 */
export async function quotePayout(token: string, query: FeeQuery, send: typeof fetch = fetch, sleep: Sleep = wait): Promise<number | null> {
  const targets = [...(query.sku ? ['listings/' + encodeURIComponent(query.sku)] : []), 'items/' + encodeURIComponent(query.asin)];
  for (const target of targets) {
    // 手数料APIは1秒に1回まで。429のときだけ少し待って1回やり直す。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await send(`${endpoint}/products/fees/v0/${target}/feesEstimate`, {
          method: 'POST',
          headers: { 'x-amz-access-token': token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''),
            'User-Agent': 'BussanAdmin/1.0 (Language=TypeScript; Platform=Supabase)', 'Content-Type': 'application/json' },
          body: JSON.stringify({ FeesEstimateRequest: {
            MarketplaceId: marketplace, IsAmazonFulfilled: query.fba, Identifier: query.asin,
            PriceToEstimateFees: { ListingPrice: { CurrencyCode: 'JPY', Amount: query.price } },
          } }),
          signal: AbortSignal.timeout(8500),
        });
        if (response.status === 429 && attempt === 0) { await response.body?.cancel(); await sleep(2200); continue; }
        const payout = response.ok ? payoutFromFees(query.price, await response.json().catch(() => null)) : null;
        if (!response.ok) await response.body?.cancel();
        if (payout !== null) return payout;
      } catch { /* 次の取り方を試す */ }
      break;
    }
    await sleep(1100);
  }
  return null;
}
