// 3アプリ化 第5段階：設定が無いアプリ（長部）は今までの値、設定があるアプリはその値だけを使う。
import { expectedSellerIds, fbaSenders } from './amazonTenant.ts';
const equal = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
const defaults = { 'amazon-1': 'SELLER1', 'amazon-2': 'SELLER2' } as const;
const sender = { name: '長部', postalCode: '000-0000', stateOrProvinceCode: '東京都', city: '千代田区', addressLine1: '1-1', countryCode: 'JP', phoneNumber: '0000000000' };

Deno.test('設定が無ければ今までの値', () => {
  Deno.env.delete('AMAZON_EXPECTED_SELLERS'); Deno.env.delete('AMAZON_FBA_SENDERS');
  equal(expectedSellerIds(defaults), defaults);
  equal(fbaSenders({ 'amazon-1': sender, 'amazon-2': sender }), { 'amazon-1': sender, 'amazon-2': sender });
});
Deno.test('設定があれば、書いた枠だけを使い、書いていない枠は長部の値に流れない', () => {
  Deno.env.set('AMAZON_EXPECTED_SELLERS', JSON.stringify({ 'amazon-1': ' MAYU1 ' }));
  equal(expectedSellerIds(defaults), { 'amazon-1': 'MAYU1', 'amazon-2': '' });
  const mayu = { ...sender, name: '久保田', addressLine2: '' };
  Deno.env.set('AMAZON_FBA_SENDERS', JSON.stringify({ 'amazon-1': mayu, 'amazon-2': { name: '途中' } }));
  equal(fbaSenders({ 'amazon-1': sender, 'amazon-2': sender }), { 'amazon-1': { ...sender, name: '久保田' }, 'amazon-2': null });
  Deno.env.delete('AMAZON_EXPECTED_SELLERS'); Deno.env.delete('AMAZON_FBA_SENDERS');
});
Deno.test('形が壊れた設定は今までの値', () => {
  Deno.env.set('AMAZON_EXPECTED_SELLERS', '{壊れた');
  equal(expectedSellerIds(defaults), defaults);
  Deno.env.delete('AMAZON_EXPECTED_SELLERS');
});
