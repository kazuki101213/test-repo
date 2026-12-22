import type { Product } from '@bussan/shared';

const excludedWords = '交換・修理用 リケーブル 付属品のみ';
const roundUpHundred = (amount: number) => Math.sign(amount) * Math.ceil(Math.abs(amount) / 100) * 100;
const positive = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

type Variant = { cost: number; payout: number | null };

/**
 * フリマウォッチ用CSV。商品（色違いも別の番号）ごとに1行（2026-11-25 ユーザー指定）。付属品・状態の通り（同じASIN）だけその商品の行にまとめる。
 * 上限は通りの中で一番高い仕入れ目標金額、pmin は一番安い仕入れ目標金額から出す。1通りしかない番号は今までと同じ文字。
 */
export function furimaWatchCsvRows(products: readonly Product[], stock: ReadonlyMap<string, number>) {
  const groups = new Map<string, Product[]>();
  for (const product of products) {
    // 2026-12-04 ユーザー指示：「通知しない」にチェックした商品は見張りに入れない。
    if (product.notify_muted) continue;
    // 2026-11-25 ユーザー指定：色違い（金額が違う）は商品ごとに別の行・別の通知。
    const key = 'id:' + product.id;
    groups.set(key, [...(groups.get(key) ?? []), product]);
  }

  return [...groups.values()].flatMap(group => {
    const first = group[0]!;
    const model = group.map(product => product.model_no?.trim()).find(Boolean);
    const variants: Variant[] = group.flatMap(product => [
      ...(positive(product.target_cost) ? [{ cost: product.target_cost, payout: product.payout_estimate }] : []),
      ...(product.product_options ?? []).filter(option => option.is_active && positive(option.target_cost))
        .map(option => ({ cost: option.target_cost as number, payout: option.payout_estimate })),
    ]);
    if (!model || !variants.length || group.some(product => !product.asin.trim())) return [];

    const top = variants.reduce((best, variant) => variant.cost > best.cost ? variant : best);
    const lowest = Math.min(...variants.map(variant => variant.cost));
    const count = group.length + group.reduce((sum, product) => sum + (product.product_options ?? []).filter(option => option.is_active).length, 0);
    const held = group.reduce((sum, product) => sum + (stock.get(product.asin.trim().toUpperCase()) ?? 0), 0);
    const profit = top.payout === null ? '' : roundUpHundred(top.payout - top.cost);
    // 2026-11-25 ユーザー指定（全員）：1通りの番号は、メーカーの後に色・付属品や状態を書く（空欄なら今までどおり）。
    const head = (first.maker ?? '').trim().split(/\s+/)[0] ?? '';
    const maker = count > 1 ? head
      : first.color?.trim() || first.variant_label?.trim()
        ? [head, first.color?.trim(), first.variant_label?.trim()].filter(Boolean).join(' ')
        : first.maker ?? '';
    // 2026-12-22 通りにも自分の品番が付いた。通りがあるときは、商品と通りの品番を並べる（例：684・685）。
    const optionNumbers = group.flatMap(product => (product.product_options ?? []).filter(option => option.is_active && option.product_no != null).map(option => option.product_no as number));
    const number = group.length > 1 ? group.map(product => product.product_no ?? '').join('・')
      : optionNumbers.length ? [first.product_no ?? '', ...optionNumbers].join('・')
      : (first.product_no ?? '') + (count > 1 ? '・' + count + '通り' : '');
    const name = [
      first.turnover ?? '', held, roundUpHundred(top.cost), model, maker,
      group.some(product => product.has_sold_before) ? '有' : '無',
    ].map(value => '【' + value + '】').join('') + '(' + profit + ')(' + number + ')';

    return [{
      name,
      switchAll: 'TRUE',
      kws: model,
      kwes: excludedWords,
      pmin: roundUpHundred(lowest / 2),
      pmax: roundUpHundred(top.cost * 11 / 10),
      sve: '',
      nickname: '',
      nicknameExs: '',
      itemStatuses: model === 'Aprica ラクリス' ? '1,2' : '1,2,3,4,5',
      freeShipping: '',
      kwsTitle: '',
      kwesTitle: excludedWords,
      autoBuy: 'FALSE',
      gotoBuy: 'FALSE',
      type: 'normal',
    }];
  });
}
