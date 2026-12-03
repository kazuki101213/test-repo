/**
 * 2026-12-03 ユーザー指示：仕入れリストの商品がリモコン・電源ケーブルなら、在庫登録の作業区分を「付属品」にし、
 * 商品名を「リモコン」「電源ケーブル」にする（型番はつけない：2026-12-03 ユーザー指示「リモコンはリモコンだけでいい」）。
 * リモコン単体なら付属品。本体の型番が分かっているもの（model_no・商品マスタあり）は本体として扱う。
 */
type DraftLike = { title?: string | null; model_no?: string | null; product_id?: string | null };
export type AccessoryKind = 'リモコン' | '電源ケーブル';

const normalized = (title?: string | null) => (title ?? '').normalize('NFKC');
const isBody = (draft: DraftLike) => !!((draft.model_no ?? '').trim() || (draft.product_id ?? '').trim());

export function accessoryKindOf(draft: DraftLike): AccessoryKind | null {
  if (isBody(draft)) return null;
  const title = normalized(draft.title);
  if (/リモコン|remote\s*control/i.test(title)) return 'リモコン';
  if (/電源\s*(?:ケーブル|コード)|メガネ\s*(?:ケーブル|コード)/.test(title)) return '電源ケーブル';
  return null;
}

export function isRemoteControlPurchase(draft: DraftLike): boolean {
  return accessoryKindOf(draft) === 'リモコン';
}

/** 付属品として登録するときの商品名。付属品でなければ空文字。 */
export function accessoryTitleFor(draft: DraftLike): string {
  return accessoryKindOf(draft) ?? '';
}
