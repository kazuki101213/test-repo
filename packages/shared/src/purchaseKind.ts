/**
 * 2026-12-03 ユーザー指示：仕入れリストの商品がリモコン・電源ケーブルなら、在庫登録の作業区分を「付属品」にし、
 * 商品名を「型番 リモコン」（型番が読めないときは「リモコン」）、「電源ケーブル」にする。
 * 商品名に「リモコン」などがあっても、本体の型番が分かっているもの（model_no・商品マスタあり）や
 * 「リモコン付」「リモコンなし」「リモコン欠品」のように本体の説明として書かれているものは本体として扱う。
 */
type DraftLike = { title?: string | null; model_no?: string | null; product_id?: string | null };
export type AccessoryKind = 'リモコン' | '電源ケーブル';

const normalized = (title?: string | null) => (title ?? '').normalize('NFKC');
const isBody = (draft: DraftLike) => !!((draft.model_no ?? '').trim() || (draft.product_id ?? '').trim());

export function accessoryKindOf(draft: DraftLike): AccessoryKind | null {
  if (isBody(draft)) return null;
  const title = normalized(draft.title);
  if (/本体のみ/.test(title)) return null;
  if (/リモコン|remote\s*control/i.test(title)) return /リモコン\s*(?:付|つき|有|あり|無|なし|欠|同梱)/.test(title) ? null : 'リモコン';
  if (/電源\s*(?:ケーブル|コード)|メガネ\s*(?:ケーブル|コード)/.test(title)) return /電源\s*(?:ケーブル|コード)\s*(?:付|つき|有|あり|無|なし|欠|同梱)/.test(title) ? null : '電源ケーブル';
  return null;
}

export function isRemoteControlPurchase(draft: DraftLike): boolean {
  return accessoryKindOf(draft) === 'リモコン';
}

// よく仕入れるリモコンの型番（シャープ GB212PA・AN-65RC1、ソニー RMT-VR110J、パナソニック N2QAYB001143、東芝 SE-R0457・CT-90320 など）。
const REMOTE_MODELS = [/\bGB\d{3}[A-Z]{2}\b/, /\bRMT-?[A-Z]{0,3}\d{2,4}[A-Z]?\b/, /\bN2Q[A-Z]{3}\d{6}\b/, /\bAN-?\d{2,3}RC\d\b/, /\bSE-?R\d{4}\b/, /\bCT-?9\d{4}\b/];

export function remoteModelNo(title?: string | null): string {
  const text = normalized(title).toUpperCase();
  for (const pattern of REMOTE_MODELS) {
    const found = pattern.exec(text);
    if (found) return found[0];
  }
  return '';
}

/** 付属品として登録するときの商品名。付属品でなければ空文字。 */
export function accessoryTitleFor(draft: DraftLike): string {
  const kind = accessoryKindOf(draft);
  if (kind === 'リモコン') { const model = remoteModelNo(draft.title); return model ? `${model} リモコン` : 'リモコン'; }
  return kind ?? '';
}
