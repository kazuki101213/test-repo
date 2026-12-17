// 3アプリ化 第5段階（2026-12-17）：アプリごとに違う Amazon の値（出品者ID・FBA納品の発送元）を、関数の秘密の設定から読む。
// 設定が無いアプリ（長部のアプリ）は、今までの値をそのまま使う。
// AMAZON_EXPECTED_SELLERS：{"amazon-1":"出品者ID","amazon-2":"出品者ID"}（使わない方は空でよい）
// AMAZON_FBA_SENDERS：{"amazon-1":{name,postalCode,stateOrProvinceCode,city,addressLine1,addressLine2?,countryCode,phoneNumber},"amazon-2":{…}}
export type AmazonSlot = 'amazon-1' | 'amazon-2';
export type FbaSender = { name: string; postalCode: string; stateOrProvinceCode: string; city: string; addressLine1: string; addressLine2?: string; countryCode: string; phoneNumber: string };

function envJson(name: string): Record<string, unknown> | null {
  try {
    const raw = Deno.env.get(name);
    if (!raw?.trim()) return null;
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; } // 環境変数を読めない（テストなど）・形が壊れているときは今までの値
}

export function expectedSellerIds(defaults: Record<AmazonSlot, string>): Record<AmazonSlot, string> {
  const custom = envJson('AMAZON_EXPECTED_SELLERS');
  if (!custom) return defaults;
  const pick = (slot: AmazonSlot) => typeof custom[slot] === 'string' ? (custom[slot] as string).trim() : '';
  // 設定があるアプリでは、書いていない枠は「どの出品者IDとも合わない」にして、長部の出品者IDに流れないようにする
  return { 'amazon-1': pick('amazon-1'), 'amazon-2': pick('amazon-2') };
}

function sender(value: unknown): FbaSender | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const keys = ['name', 'postalCode', 'stateOrProvinceCode', 'city', 'addressLine1', 'countryCode', 'phoneNumber'] as const;
  if (!keys.every(key => typeof v[key] === 'string' && (v[key] as string).trim())) return null;
  const out: FbaSender = Object.fromEntries(keys.map(key => [key, (v[key] as string).trim()])) as FbaSender;
  if (typeof v.addressLine2 === 'string' && v.addressLine2.trim()) out.addressLine2 = v.addressLine2.trim();
  return out;
}

export function fbaSenders<T extends Record<AmazonSlot, FbaSender>>(defaults: T): Record<AmazonSlot, FbaSender | null> {
  const custom = envJson('AMAZON_FBA_SENDERS');
  if (!custom) return defaults;
  return { 'amazon-1': sender(custom['amazon-1']), 'amazon-2': sender(custom['amazon-2']) };
}
