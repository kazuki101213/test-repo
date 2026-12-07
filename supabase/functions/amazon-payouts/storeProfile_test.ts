import { fetchStoreProfile } from './storeProfile.ts';
function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const reply = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
Deno.test('ショップ名と事業者の名前・住所を読む', async () => {
  const p = await fetchStoreProfile('t', ((url: string) => url.endsWith('marketplaceParticipations')
    ? reply(200, { payload: [{ marketplace: { id: 'ATVPDKIKX0DER' }, storeName: 'US' }, { marketplace: { id: 'A1VC38T7YXB528' }, storeName: 'テスト店' }] })
    : reply(200, { payload: { business: { name: '久保田商店', registeredBusinessAddress: { postalCode: '153-0000', stateOrProvinceCode: '東京都', city: '目黒区', addressLine1: '1-2-3' } }, primaryContact: { name: '久保田 太郎' } } })) as typeof fetch);
  assertEquals([p.storeName, p.businessName, p.businessPostal, p.businessAddress, p.contactName], ['テスト店', '久保田商店', '153-0000', '東京都目黒区1-2-3', '久保田 太郎']);
});
Deno.test('事業者情報だけ読めないときは、読めた分と状態を返す', async () => {
  const p = await fetchStoreProfile('t', ((url: string) => url.endsWith('marketplaceParticipations')
    ? reply(200, { payload: [{ marketplace: { id: 'A1VC38T7YXB528' }, storeName: 'テスト店' }] }) : reply(403, { errors: [] })) as typeof fetch);
  assertEquals([p.storeName, p.businessName, p.status], ['テスト店', null, { participations: 200, account: 403 }]);
});
Deno.test('どちらも読めないときはエラー', async () => {
  let failed = false;
  try { await fetchStoreProfile('t', (() => reply(403, {})) as typeof fetch); } catch { failed = true; }
  assertEquals(failed, true);
});
