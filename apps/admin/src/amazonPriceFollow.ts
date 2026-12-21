// 2026-12-21 ユーザー指示：同じASIN・同じコンディションで出品中の商品が複数あるとき、
// 古い商品の価格を反映したら、それより新しい商品には「その価格＋1円」（3点目は＋2円…）を自動で反映する。
// 2回ずつ価格改定する手間をなくすため。古い・新しいは通番号（同じなら登録日時）で決める。
export type FollowCandidate = {
  id: string;
  sku: string;
  lot_seq: number | null;
  created_at: string | null;
  asin: string | null;
  condition: string | null;
  status: string;
  sales_channel: string | null;
  is_accessory: boolean;
};

const supportedChannel = (channel: string | null) => /^(?:FBA|自己発送|Amazon)(?:[12１２])?$/.test(channel ?? '');
const text = (value: string | null | undefined) => (value ?? '').trim();

function older(a: FollowCandidate, b: FollowCandidate) {
  const sa = a.lot_seq ?? Number.MAX_SAFE_INTEGER, sb = b.lot_seq ?? Number.MAX_SAFE_INTEGER;
  if (sa !== sb) return sa - sb;
  const ca = a.created_at ?? '', cb = b.created_at ?? '';
  if (ca !== cb) return ca < cb ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 価格を反映した商品（self）より新しい、同じASIN・同じコンディションの出品中の商品を古い順に返す。 */
export function followTargets(self: FollowCandidate, rows: FollowCandidate[]): FollowCandidate[] {
  const asin = text(self.asin), condition = text(self.condition);
  if (!asin || !condition) return [];
  return rows
    .filter(row => row.id !== self.id
      && text(row.asin) === asin
      && text(row.condition) === condition
      && row.status === '出品中'
      && supportedChannel(row.sales_channel)
      && row.is_accessory === self.is_accessory
      && older(self, row) < 0)
    .sort(older);
}

/** 古い順に並べたindex番目（0から）の新しい商品につける価格。 */
export function followPrice(base: number, index: number) {
  return base + index + 1;
}

/** 画面に出す通番号（SKUの先頭）。 */
export function followSerial(sku: string) {
  return sku.split(/[-_]/)[0] || sku;
}

// 2026-12-21 拡張機能・アプリで反映した記録（app.amazon_price_updates）の表示。
export type PriceUpdate={price:number;verified:boolean;source:string;created_at:string};
export function todayStartJst(now=Date.now()){return new Date(now+9*3600_000).toISOString().slice(0,10)+'T00:00:00+09:00';}
export function updateMessage(update:PriceUpdate){
 const time=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit'}).format(new Date(update.created_at));
 const where=update.source==='extension'?'拡張機能':'アプリ';
 return `${update.verified?'価格を反映しました':'Amazonが価格の変更を受け付けました'}（${where} ${time}・${update.price.toLocaleString('ja-JP')}円）`;
}
