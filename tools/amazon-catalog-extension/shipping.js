

// 登録画面で手で直した電池の数・重量。両方空なら自動に任せる（null）。
export function batteryInput(battery) {
  const count = String(battery?.count ?? '').trim(), weight = String(battery?.weightGrams ?? '').trim();
  if (!count && !weight) return null;
  if (!/^\d{1,3}$/.test(count) || Number(count) < 1 || Number(count) > 100 || !/^\d+(\.\d{1,2})?$/.test(weight) || !(Number(weight) > 0) || Number(weight) > 10000) {
    throw new Error('電池の数（1〜100）と重量（電池だけの合計グラム）を確認してください。');
  }
  return { p_count: Number(count), p_weight_g: Number(weight) };
}
