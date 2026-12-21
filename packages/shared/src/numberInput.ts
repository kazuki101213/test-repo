// 2026-12-21 ユーザー指示：アプリの入力欄は全角でも半角でも入力できるようにする。
// 金額の欄だけは「12,800」のように自動でカンマを付け、通番号・品番・数量・日数などの数字の欄にはカンマを付けない。
// 全角の数字・小数点・マイナス・カンマ・空白が混ざっても入力エラーにせず、半角の数字として扱う。

export type NumberInputOptions = {
  /** 小数を入れられる欄（寸法・重さ・絞り込みなど）。入力の種類（キーボード）と確認に使う */
  decimal?: boolean;
  /** マイナスを入れられる欄（返金の差額・印刷位置の調整など）。今は表示の切り替えには使わず、確認は最小値で行う */
  negative?: boolean;
};

/** 全角の英数字・記号を半角に直す（NFKC）。マイナスに見える文字は「-」にそろえる。 */
export function toHalfWidth(raw: string): string {
  return raw.normalize('NFKC').replace(/[‐‑‒–—―−ー]/g, '-');
}

/** 入力された文字を、半角でカンマの無い数字の文字列にする（入力途中の「1.」「-」は残す）。 */
export function cleanNumberInput(raw: string, options: NumberInputOptions = {}): string {
  let text = toHalfWidth(raw).replace(/[\s,、]/g, '').replace(/[^0-9.\-]/g, '');
  // マイナスは消さない（「－5」を「5」と別の数にしないため）。マイナスを許さない欄では、送る前に最小値の確認で止める。
  const minus = text.startsWith('-') ? '-' : '';
  text = text.replace(/-/g, '');
  // 小数点は整数の欄でも消さない（「12.5」を「125」と別の金額にしないため）。整数の欄では、送る前に「整数で入力してください」で止める。
  const dot = text.indexOf('.');
  if (dot >= 0) text = `${text.slice(0, dot + 1)}${text.slice(dot + 1).replace(/\./g, '')}`;
  if (text.startsWith('.')) text = `0${text}`;
  // 先頭の余分な0は取る（「007」→「7」、「0.5」はそのまま）。
  text = text.replace(/^0+(?=\d)/, '');
  return `${minus}${text}`;
}

/** 数字の文字列を数にする。空や入力途中（「-」だけ）は NaN。 */
export function numberInputValue(clean: string): number {
  return /\d/.test(clean) ? Number(clean.endsWith('.') ? clean.slice(0, -1) : clean) : Number.NaN;
}

/** 表示用の文字にする。金額の欄（comma）は整数部分に3桁ごとのカンマを付ける。 */
export function formatNumberInput(clean: string, comma: boolean): string {
  if (!comma) return clean;
  const match = clean.match(/^(-?)(\d*)(\.?\d*)$/);
  if (!match) return clean;
  return `${match[1]}${(match[2] ?? '').replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${match[3] ?? ''}`;
}

/** カンマを付け直したあと、カーソルを同じ文字の後ろに戻す位置を求める。 */
export function caretAfterNumberFormat(raw: string, caret: number, formatted: string, options: NumberInputOptions = {}): number {
  const kept = cleanNumberInput(raw.slice(0, caret), options).length;
  if (kept <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (formatted.charAt(i) !== ',' && ++seen === kept) return i + 1;
  }
  return formatted.length;
}
