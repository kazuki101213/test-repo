// 2026-12-25 メルカリShopsの注文番号 → 商品番号（誰でも見られる商品ページ用）。ログイン後に1回読み込む。
import { getSupabase } from './supabase';
import { shopsProductIds } from './shopsProductIds';
// 読めなかったときは10秒あけて最大3回まで読み直す（通信の一時的な失敗で↗が出ないままにならないように）。
export async function loadShopsProducts(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 10000));
    if (await readShopsProducts()) return true;
  }
  return false;
}
async function readShopsProducts(): Promise<boolean> {
  const { data, error } = await getSupabase().from('shops_order_products').select('order_id,product_id').not('product_id', 'is', null);
  if (error) return false;
  shopsProductIds.clear();
  for (const row of (data || []) as { order_id: string; product_id: string | null }[]) if (row.product_id) shopsProductIds.set(row.order_id, row.product_id);
  return true;
}
