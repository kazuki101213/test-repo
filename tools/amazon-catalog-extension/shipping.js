const parcelSizes = [
  [60, 2], [80, 5], [100, 10], [120, 15], [140, 20], [160, 25], [180, 30], [200, 30],
];

export function parcelSize(packageInfo) {
  if (!packageInfo) return '';
  const { sidesMm, weightG } = packageInfo;
  if (sidesMm?.length !== 3 || ![...sidesMm, weightG].every(value => Number.isFinite(value) && value > 0)) return '';
  const totalMm = sidesMm.reduce((sum, side) => sum + side, 0);
  if (Math.max(...sidesMm) > 1700) return '';
  const size = parcelSizes.find(([cm, kg]) => totalMm <= cm * 10 && weightG <= kg * 1000);
  return size ? String(size[0]) : '';
}

// Amazonのサイズ区分（FBAの基準。DB の app.amazon_size_tier_of と同じ決まり）。
export function sizeTier(packageInfo) {
  const { sidesMm, weightG } = packageInfo ?? {};
  if (sidesMm?.length !== 3 || ![...sidesMm, weightG].every(value => Number.isFinite(value) && value > 0)) return '';
  const [long, middle, short] = [...sidesMm].sort((a, b) => b - a);
  if (long <= 250 && middle <= 180 && short <= 20 && weightG <= 250) return '小型';
  if (long <= 450 && middle <= 350 && short <= 200 && weightG <= 9000) return '標準';
  return long + middle + short < 2000 && weightG < 40000 ? '大型' : '特大型';
}

export function shippingCategory(categories, title, packageInfo) {
  const categoryText = categories.join(' ');
  if (/モニター(?:アーム|スタンド|用)|ディスプレイ(?:アーム|スタンド|用)/i.test(title)) return '小';
  if (/(?:ブルーレイ|Blu[ -]?ray)[・\s]*(?:(?:ディスク|DVD)[・\s]*)?レコーダー/i.test(categoryText + ' ' + title)) return 'ブ';
  if (/PCモニター|液晶モニター|ゲーミングモニター|ディスプレイ/i.test(categoryText) ||
      /(?:^|[\s>])モニター(?:$|[\s>])/.test(categoryText) ||
      /ゲーミングモニター|液晶モニター|PCモニター/i.test(title)) return 'モ';
  if (/イヤホン|ヘッドホン|ヘッドフォン|ヘッドセット|リモコン|ケーブル|変換アダプタ|充電器|マウス|メモリーカード|USBメモリ/i.test(categoryText + ' ' + title)) return '小';
  return parcelSize(packageInfo) === '60' ? '小' : '';
}

export function catalogShippingSize(category, packageInfo) {
  if (category === 'ブ') return '120';
  if (category === 'モ') return '140';
  return parcelSize(packageInfo);
}

// 2026-12-02 ユーザー指示：入札計算ツールが計算できない商品（回転などが空）を商品リストに入れない。
// 型番・メーカー・ジャンル・回転・販売想定金額がそろわないと追加できない。足りない項目名を返す。
export function missingCatalogFields(values) {
  const text = key => String(values?.[key] ?? '').trim();
  const price = Number(text('list_price'));
  return [
    // 2026-12-18 ユーザー指示：サイズ区分（ブ・モ・小）で仕入れの作業ライン（納品担当者の単価）を決めるので、空では追加できない。
    ['model_no', '型番'], ['maker', 'メーカー'], ['genre', 'ジャンル'], ['shipping_category', 'サイズ区分'], ['turnover', '回転'],
  ].filter(([key]) => !text(key)).map(([, label]) => label)
    .concat(Number.isSafeInteger(price) && price > 0 ? [] : ['販売想定金額']);
}

// 登録画面で手で直した電池の数・重量。両方空なら自動に任せる（null）。
export function batteryInput(battery) {
  const count = String(battery?.count ?? '').trim(), weight = String(battery?.weightGrams ?? '').trim();
  if (!count && !weight) return null;
  if (!/^\d{1,3}$/.test(count) || Number(count) < 1 || Number(count) > 100 || !/^\d+(\.\d{1,2})?$/.test(weight) || !(Number(weight) > 0) || Number(weight) > 10000) {
    throw new Error('電池の数（1〜100）と重量（電池だけの合計グラム）を確認してください。');
  }
  return { p_count: Number(count), p_weight_g: Number(weight) };
}
