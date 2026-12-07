// 2026-12-07 ユーザー指示：委託業務報酬（アカウント外注の精算）のアカウント情報を、Amazonの登録内容から入れる。
// 読み取りだけ（Sellers API）。保存はしない。画面で確かめてから保存する。
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const text = (v: unknown, max = 200): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
const JAPAN = 'A1VC38T7YXB528';

export type StoreProfile = {
  storeName: string | null; businessName: string | null; businessPostal: string | null; businessAddress: string | null;
  contactName: string | null; contactPostal: string | null; contactAddress: string | null;
  status: { participations: number; account: number };
};

const joinAddress = (a: Obj) => [a.stateOrProvinceCode, a.city, a.districtOrCounty, a.addressLine1, a.addressLine2, a.addressLine3]
  .map(v => text(v, 200)).filter(Boolean).join('') || null;

export async function fetchStoreProfile(token: string, fetcher: typeof fetch = fetch): Promise<StoreProfile> {
  const headers = { 'x-amz-access-token': token, 'x-amz-date': new Date().toISOString().replace(/[:-]|\.\d{3}/g, ''), 'user-agent': 'BussanAdmin/1.0 (Language=TypeScript; Platform=Supabase)' };
  const read = async (path: string) => {
    const response = await fetcher(`https://sellingpartnerapi-fe.amazon.com${path}`, { headers, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!response) return { status: 599, body: {} as Obj };
    if (!response.ok) return { status: response.status, body: {} as Obj };
    // 成功なのに中身が読めないときは 598 として、空のまま「読み込めた」と見せない。
    const json = await response.json().catch(() => null);
    return json && typeof json === 'object' ? { status: response.status, body: obj(json) } : { status: 598, body: {} as Obj };
  };
  const [participations, account] = await Promise.all([read('/sellers/v1/marketplaceParticipations'), read('/sellers/v1/account')]);
  if (participations.status !== 200 && account.status !== 200) {
    throw new Error(`Amazonから読み込めませんでした（ショップ情報 HTTP ${participations.status}・事業者情報 HTTP ${account.status}）。`);
  }
  const japan = list(participations.body.payload).map(obj).find(row => obj(row.marketplace).id === JAPAN);
  const payload = obj(account.body.payload);
  const business = obj(payload.business);
  const contact = obj(payload.primaryContact);
  return {
    storeName: text(japan?.storeName),
    businessName: text(business.name), businessPostal: text(obj(business.registeredBusinessAddress).postalCode, 20),
    businessAddress: joinAddress(obj(business.registeredBusinessAddress)),
    contactName: text(contact.name), contactPostal: text(obj(contact.address).postalCode, 20), contactAddress: joinAddress(obj(contact.address)),
    status: { participations: participations.status, account: account.status },
  };
}
