// 2026-12-21 ユーザー指示：Amazon出品価格の入力欄は、カンマを打たなくても自動で「12,800」のようにカンマを付ける。
// カンマ付き・カンマなし・全角数字・空白が混ざっても入力エラーにせず、数字だけを同じ金額として扱う。
const FULL_WIDTH_DIGITS = /[０-９]/g;

/** 入力された文字から数字だけを取り出す（全角数字は半角に直す。先頭の0は除く）。 */
export function priceDigits(raw: string): string {
  const digits = raw.replace(FULL_WIDTH_DIGITS, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\D/g, '');
  return digits.replace(/^0+(?=\d)/, '').replace(/^0$/, '');
}

/** 数字を3桁ごとのカンマ付きで表示する（数字が無ければ空）。 */
export function formatPriceInput(raw: string): string {
  return priceDigits(raw).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** カンマを付け直したあと、入力位置（カーソル）を同じ数字の後ろに戻すための位置を求める。 */
export function caretAfterFormat(raw: string, caret: number, formatted: string): number {
  const digitsBefore = priceDigits(raw.slice(0, caret)).length;
  if (digitsBefore <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (/\d/.test(formatted.charAt(i)) && ++seen === digitsBefore) return i + 1;
  }
  return formatted.length;
}
