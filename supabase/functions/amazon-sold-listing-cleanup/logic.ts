// 2026-12-29 ユーザー指示：売れて30日たった商品の、Amazonに残っている出品（SKU）をAPIで自動削除する。
// 消した出品は元に戻せない。在庫・購入可能・ASIN・スイッチのどれか1つでも確かめられなければ消さない。
export const marketplace = 'A1VC38T7YXB528';
type Obj = Record<string, any>;
export type Candidate = { item_id: string; sku: string; asin: string; sold_on: string; fulfillment: 'fba' | 'self' };
export type CleanupApi = {
  get: (sku: string) => Promise<Obj | null>;
  inventory: (sku: string) => Promise<Obj[]>;
  remove: (sku: string) => Promise<Obj>;
};
export type RecordState = 'requested' | 'deleted' | 'absent' | 'skipped';
export type Deps = {
  api: CleanupApi;
  /** 記録する。requested は、スイッチが入っていて今も対象のときだけ true */
  record: (row: Candidate, state: RecordState, reason?: string) => Promise<boolean>;
  /** 残り時間があるか（関数の時間切れの前に止める） */
  hasTime?: () => boolean;
};
export type Outcome = 'would-delete' | 'deleted' | 'requested' | 'absent' | 'skipped' | 'refused' | 'error';
export type CleanupRow = { sku: string; soldOn: string; outcome: Outcome; reason?: string };

const numbers = (value: unknown): number[] => typeof value === 'number' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(numbers) : [];

/** このSKUを消せない理由。消してよければ null */
export function blockReason(row: Candidate, listing: Obj, inventory: Obj[]): string | null {
  const summary = (Array.isArray(listing.summaries) ? listing.summaries : []).find((s: Obj) => s?.marketplaceId === marketplace);
  if (listing.sku !== row.sku || !summary || !Array.isArray(summary.status)) return '出品の状態を確認できません';
  if (summary.asin !== row.asin) return 'ASINがアプリの商品と違います';
  if (summary.status.includes('BUYABLE')) return '購入できる状態です';
  const offers: Obj[] = Array.isArray(listing.fulfillmentAvailability) ? listing.fulfillmentAvailability : [];
  if (offers.some(o => o?.fulfillmentChannelCode !== 'AMAZON_JP' && Number(o?.quantity ?? 0) !== 0)) return '自己発送の在庫が残っています';
  const rows = inventory.filter(v => v?.sellerSku === row.sku);
  const fba = row.fulfillment === 'fba' || offers.some(o => o?.fulfillmentChannelCode === 'AMAZON_JP');
  if (fba && !rows.length) return 'FBAの在庫数を確認できません';
  for (const v of rows) {
    if (!Number.isSafeInteger(v.totalQuantity)) return 'FBAの在庫数を確認できません';
    // 合計に入らない内訳（注文の引き当て・調査中・納品中）も0であることを確かめる
    if (v.totalQuantity !== 0 || numbers(v.inventoryDetails).some(n => n !== 0)) return 'FBAに在庫が残っています';
  }
  return null;
}

export async function cleanupBatch(rows: Candidate[], deps: Deps, options: { dryRun: boolean; maxDeletes: number }) {
  const { api, record } = deps;
  const results: CleanupRow[] = [];
  let sent = 0;
  const check = async (row: Candidate) => {
    const listing = await api.get(row.sku);
    return { listing, reason: listing ? blockReason(row, listing, await api.inventory(row.sku)) : null };
  };
  for (const row of rows) {
    if (deps.hasTime && !deps.hasTime()) break;
    if (sent >= options.maxDeletes) break;
    const add = (outcome: Outcome, reason?: string) => results.push({ sku: row.sku, soldOn: row.sold_on, outcome, ...(reason ? { reason } : {}) });
    try {
      const { listing, reason } = await check(row);
      if (!listing) {
        if (!options.dryRun) await record(row, 'absent');
        add('absent'); continue;
      }
      if (reason) {
        if (!options.dryRun) await record(row, 'skipped', reason);
        add('skipped', reason); continue;
      }
      if (options.dryRun) { sent++; add('would-delete'); continue; }
      // 先に「送る」と記録する。スイッチが切れた・対象から外れた（返品が入ったなど）ときは false になり、送らない
      if (!await record(row, 'requested')) { add('refused', 'スイッチが切れているか、対象から外れました'); continue; }
      sent++;
      const answer = await api.remove(row.sku);
      const errors = (Array.isArray(answer.issues) ? answer.issues : []).filter((v: Obj) => v?.severity === 'ERROR');
      if (answer.status !== 'ACCEPTED' || errors.length) {
        const message = 'Amazonが削除を受け付けませんでした' + (errors[0]?.message ? '：' + String(errors[0].message).slice(0, 200) : '');
        await record(row, 'skipped', message);
        add('error', message); continue;
      }
      // 削除は少し遅れて反映される。消えていれば完了、まだなら次の日に確かめ直す
      if (await api.get(row.sku).catch(() => undefined) === null) { await record(row, 'deleted'); add('deleted'); }
      else add('requested');
    } catch (cause) {
      // 結果が分からないときは記録を変えない（requested のまま残り、次の回にAmazonで確かめ直す）
      add('error', cause instanceof Error ? cause.message.slice(0, 200) : '通信に失敗しました');
      if (results.slice(-3).length === 3 && results.slice(-3).every(r => r.outcome === 'error')) break;
    }
  }
  const counts: Partial<Record<Outcome, number>> = {};
  for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return { dryRun: options.dryRun, candidates: rows.length, checked: results.length, counts, results };
}
