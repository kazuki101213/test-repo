import { assertEquals } from 'jsr:@std/assert@1';
import { editAccepted, listingImages, listingSource, parseJudgement, planFor } from './sources.ts';

Deno.test('仕入れ先のURLを読む（4サイト・ほかは使わない）', () => {
  assertEquals(listingSource('https://auctions.yahoo.co.jp/jp/auction/q1254896262')?.site, 'ヤフオク');
  assertEquals(listingSource('https://page.auctions.yahoo.co.jp/jp/auction/k1255575761')?.page, 'https://auctions.yahoo.co.jp/jp/auction/k1255575761');
  assertEquals(listingSource('https://jp.mercari.com/transaction/m97647524133')?.page, 'https://jp.mercari.com/item/m97647524133');
  assertEquals(listingSource('https://paypayfleamarket.yahoo.co.jp/item/z734612452')?.site, 'Yahoo!フリマ');
  assertEquals(listingSource('https://item.fril.jp/ddadc0f94965b9055d9979b6deefd472')?.site, 'ラクマ');
  assertEquals(listingSource('https://mercari-shops.com/orders/2Jb3xtEwXyi7DGgE52jmgG'), null);
  assertEquals(listingSource('http://auctions.yahoo.co.jp/jp/auction/q1254896262'), null);
  assertEquals(listingSource('https://evil.example/jp/auction/q1254896262'), null);
  assertEquals(listingSource(null), null);
});

const y = (n: number) => `https://auctions.c.yimg.jp/images.auctions.yahoo.co.jp/image/dr000/a/i-img900x900-${n}.jpg`;

Deno.test('ヤフオク：JSON-LDはこのオークションIDの商品だけ使う', () => {
  const src = listingSource('https://auctions.yahoo.co.jp/jp/auction/q1254896262')!;
  const ld = (id: string, imgs: string[]) => `<script type="application/ld+json">{"@type":"Product","url":"https://auctions.yahoo.co.jp/jp/auction/${id}","image":${JSON.stringify(imgs)}}</script>`;
  assertEquals(listingImages(ld('q1254896262', [y(3), y(4)]) + ld('x9999999999', [y(8)]), src), [y(3), y(4)]);
  assertEquals(listingImages(ld('x9999999999', [y(8)]), src), []);
});

Deno.test('ヤフオク：写真の並びが食い違うときは使わない', () => {
  const src = listingSource('https://auctions.yahoo.co.jp/jp/auction/q1254896262')!;
  const html = `{"img":[{"image":"${y(1)}"}]} {"img":[{"image":"${y(7)}"}]}`;
  assertEquals(listingImages(html, src), []);
});

Deno.test('ヤフオク：出品の写真の並びどおり、おすすめは拾わない', () => {
  const html = `<script>{"img":[{"image":"${y(2)}","width":900},{"image":"${y(1)}","width":900}],"other":"${y(9)}"}</script>`
    + `<img src="https://auctions.c.yimg.jp/images.auctions.yahoo.co.jp/image/dr000/x/rec.jpg">`;
  const src = listingSource('https://auctions.yahoo.co.jp/jp/auction/q1254896262')!;
  assertEquals(listingImages(html, src), [y(2), y(1)]);
});

Deno.test('Yahoo!フリマ：商品のJSON-LDだけ。商品が2つあるときは使わない', () => {
  const src = listingSource('https://paypayfleamarket.yahoo.co.jp/item/z734612452')!;
  const one = `<script type="application/ld+json">{"@type":"Product","image":["${y(1)}","${y(2)}","https://evil.example/a.jpg"]}</script>`;
  assertEquals(listingImages(one, src), [y(1), y(2)]);
  assertEquals(listingImages(one + one.replace(y(1), y(5)), src), []);
});

Deno.test('メルカリ：その出品IDの写真を1〜20で試す', () => {
  const src = listingSource('https://jp.mercari.com/item/m86238065915')!;
  const got = listingImages('<meta content="https://static.mercdn.net/item/detail/orig/photos/m86238065915_1.jpg">', src);
  assertEquals(got.length, 20);
  assertEquals(got[0], 'https://static.mercdn.net/item/detail/orig/photos/m86238065915_1.jpg');
});

Deno.test('ラクマ：同じ商品番号の大きい写真だけ・重ねない', () => {
  const src = listingSource('https://item.fril.jp/ddadc0f94965b9055d9979b6deefd472')!;
  const html = `<script type="application/ld+json">{"@type":"Product","image":"https://img.fril.jp/img/871920391/m/3033207198.jpg?1"}</script>`
    + `"https://img.fril.jp/img/871920391/l/3033207198.jpg?1" "https://img.fril.jp/img/871920391/l/3033207210.jpg?1" "https://img.fril.jp/img/871920391/l/3033207198.jpg?1" "https://img.fril.jp/img/999/l/1.jpg"`;
  assertEquals(listingImages(html, src), ['https://img.fril.jp/img/871920391/l/3033207198.jpg', 'https://img.fril.jp/img/871920391/l/3033207210.jpg']);
});

Deno.test('判定：本体だけは使う、付属品が一緒なら消す、付属品だけは外す', () => {
  assertEquals(planFor(parseJudgement({ body_visible: true, only_accessories: false, accessories: [] })), 'keep');
  assertEquals(planFor(parseJudgement({ body_visible: true, only_accessories: false, accessories: ['電源ケーブル'] })), 'keep');
  assertEquals(planFor(parseJudgement({ body_visible: true, only_accessories: false, accessories: ['リモコン'] })), 'edit');
  assertEquals(planFor(parseJudgement({ body_visible: false, only_accessories: true, accessories: ['リモコン'] })), 'drop');
  assertEquals(planFor(parseJudgement({ body_visible: false, only_accessories: false, accessories: [] })), 'drop');
});

Deno.test('直した写真は、付属品が消えて本体が同じときだけ使う', () => {
  const clean = parseJudgement({ body_visible: true, only_accessories: false, accessories: [] });
  assertEquals(editAccepted(clean, true), true);
  assertEquals(editAccepted(clean, false), false);
  assertEquals(editAccepted(clean, 'true'), false);
  assertEquals(editAccepted(parseJudgement({ body_visible: true, only_accessories: false, accessories: ['B-CASカード'] }), true), false);
});

Deno.test('ヤフオク：数字だけのオークションIDも読む', () => {
  assertEquals(listingSource('https://auctions.yahoo.co.jp/jp/auction/1252021472')?.id, '1252021472');
  assertEquals(listingSource('https://auctions.yahoo.co.jp/jp/auction/12345'), null);
});
