// 2026-12-03 ユーザー指示：Yahoo!フリマ・ヤフフリ・PayPayフリマは同じサイトなので、画面では「Yahoo!フリマ」に統一する。
// データベースの値（ヤフフリ・PayPayフリマ）は拡張機能・照合処理が使うので変えず、表示と選択肢だけ変える。
export const YAHOO_FLEA_LABEL='Yahoo!フリマ';
export function siteDisplayName(value:string|null|undefined):string {
  return value==='ヤフフリ'||value==='PayPayフリマ'?YAHOO_FLEA_LABEL:value??'';
}
/** 画面の表示名をデータベースの値に戻す（Yahoo!フリマ → ヤフフリ）。 */
export function siteStoredValue(value:string):string {
  return value===YAHOO_FLEA_LABEL?'ヤフフリ':value;
}
/** Legacy values remain readable while new selections identify the seller account. */
export function salesChannelLabel(value:string|null|undefined):string {
  return value==='FBA'?'FBA1':value==='自己発送'?'自己発送1':siteDisplayName(value);
}
export function isFbaChannel(value:string|null|undefined):boolean { return /^FBA(?:[12１２])?$/.test(value??''); }
export function isSelfShippingChannel(value:string|null|undefined):boolean { return /^自己発送(?:[12１２])?$/.test(value??''); }
export function isAmazonSalesChannel(value:string|null|undefined):boolean { return isFbaChannel(value)||isSelfShippingChannel(value); }
export const AMAZON_CHANNEL_SELLERS = {
  FBA1:'A1WI3OGPE43N2T',FBA2:'A3E7BXJWH9TP11',
  自己発送1:'A1WI3OGPE43N2T',自己発送2:'A3E7BXJWH9TP11',
} as const;
