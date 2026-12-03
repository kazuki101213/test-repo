/**
 * 2026-12-03 ユーザー指示：仕入れリストの商品がリモコンなら、在庫登録の作業区分を「付属品」にする。
 * 商品名に「リモコン」があっても、本体の型番が分かっているもの（model_no・商品マスタあり）や
 * 「リモコン付」「リモコンなし」「リモコン欠品」のように本体の説明として書かれているものは本体として扱う。
 */
export function isRemoteControlPurchase(draft: { title?: string | null; model_no?: string | null; product_id?: string | null }): boolean {
  const title = (draft.title ?? '').normalize('NFKC');
  if (!/リモコン|remote\s*control/i.test(title)) return false;
  if ((draft.model_no ?? '').trim() || (draft.product_id ?? '').trim()) return false;
  if (/リモコン\s*(?:付|つき|有|あり|無|なし|欠|同梱)|本体のみ/.test(title)) return false;
  return true;
}
