/** メルカリShopsの注文番号 → 商品番号（shopsProducts.ts の loadShopsProducts が入れる）。ほかのテストがこのファイルを単体で読むので import は置かない。 */
export const shopsProductIds = new Map<string, string>();
/** Public supplier product links only; never infer a product from an order number. */
export function noticeProductUrl(marketplace:string|null,id:string|null,saved:string|null):string|null{
 const rules:[string[],RegExp,string][]=[
  [['メルカリ'],/^m\d+$/i,'https://jp.mercari.com/item/'],
  [['ヤフオク'],/^[a-z]?\d+$/i,'https://auctions.yahoo.co.jp/jp/auction/'],
  [['ヤフフリ','PayPayフリマ','Yahoo!フリマ'],/^[a-z]\d+$/i,'https://paypayfleamarket.yahoo.co.jp/item/'],
  [['ラクマ'],/^[a-f0-9]{32}$/i,'https://item.fril.jp/'],
 ];
 // 2026-12-25 ユーザー指示：メルカリShopsは商品IDの欄が注文番号（買った人しか見られない注文画面）。拡張機能が読んだ商品番号があれば、
 // 誰でも見られる商品ページを開く。まだ無ければ矢印を出さない（保存してある注文画面のURLには飛ばさない）。
 if(marketplace==='メルカリ'&&id&&/^[A-Za-z0-9]{16,40}$/.test(id)&&!/^m\d+$/i.test(id)){const product=shopsProductIds.get(id);return product?'https://jp.mercari.com/shops/product/'+encodeURIComponent(product):null;}
 if(id){const rule=rules.find(([names,pattern])=>names.includes(marketplace||'')&&pattern.test(id));if(rule)return rule[2]+encodeURIComponent(id);}
 if(saved){try{const url=new URL(saved);if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)return url.href;}catch{/* Invalid stored links stay plain text. */}}
 return null;
}
