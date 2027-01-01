import { assertEquals } from 'https://cdn.jsdelivr.net/gh/denoland/deno_std@0.224.0/assert/mod.ts';
import { handler, pageTexts } from './index.ts';

Deno.test('日本の商品ページの文だけを、タグを外してそのまま返す', () => {
  const jp = 'A1VC38T7YXB528';
  assertEquals(pageTexts({ attributes: {
    item_name: [{ value: 'マイク', marketplace_id: jp }],
    included_components: [{ value: 'ケース', marketplace_id: jp }, { value: 'other', marketplace_id: 'X' }],
    product_description: [{ value: '<p>付属品：ケーブル</p>', marketplace_id: jp }],
  } }), { name: 'マイク', components: ['ケース'], bullets: [], description: ['付属品：ケーブル'] });
  assertEquals(pageTexts(null), { name: null, components: [], bullets: [], description: [] });
});

Deno.test('鍵が無い呼び出しは断る', async () => {
  assertEquals((await handler(new Request('https://example.com', { method: 'POST', body: '{}' }))).status, 401);
});
