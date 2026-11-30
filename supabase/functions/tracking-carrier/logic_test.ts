import { assertEquals } from 'jsr:@std/assert@1';
import { chooseCarrier, readResult, trackingDigits } from './logic.ts';

const today = new Date('2026-11-30T00:00:00Z');

Deno.test('追跡番号は10〜14桁の数字だけ', () => {
  assertEquals(trackingDigits('6230-8946-7976'), '623089467976');
  assertEquals(trackingDigits('定形外郵便 寺岡'), null);
});

Deno.test('各社の結果ページを読む', () => {
  assertEquals(readResult('yamato', '<p>1件目：6230-8946-7976 配達完了</p> 発送済み 11月19日 14:32 越谷', today), { found: true, firstDate: '2026-11-19' });
  assertEquals(readResult('yamato', '1件目：5652-8408-2300 伝票番号未登録', today).found, false);
  assertEquals(readResult('japanpost', '履歴情報 2026/11/19 13:10 引受 高階郵便局', today), { found: true, firstDate: '2026-11-19' });
  assertEquals(readResult('japanpost', 'お問い合わせ番号が見つかりません', today).found, false);
  assertEquals(readResult('sagawa', '最新荷物状況 詳細1 141175620250 輸送中 出荷日 2026年11月30日', today), { found: true, firstDate: '2026-11-30' });
  assertEquals(readResult('sagawa', '最新荷物状況 565284082300 該当なし お荷物データが登録されておりません。', today).found, false);
});

Deno.test('同じ番号が別の会社の古い荷物にもあるときは、仕入日に近い方', () => {
  const yamato = { carrier: 'yamato' as const, found: true, firstDate: '2026-11-19' };
  const post = { carrier: 'japanpost' as const, found: true, firstDate: '2026-10-21' };
  const sagawa = { carrier: 'sagawa' as const, found: false, firstDate: null };
  assertEquals(chooseCarrier([yamato, post, sagawa], '2026-11-19')?.carrier, 'yamato');
  // 仕入日から遠い記録しか無いときは決めない（まだ登録されていない扱い）。
  assertEquals(chooseCarrier([post, sagawa], '2026-11-29'), null);
});
