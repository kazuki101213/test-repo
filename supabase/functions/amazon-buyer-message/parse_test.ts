import { assertEquals } from "jsr:@std/assert@1";
import { parseBuyerMessage } from "./parse.ts";

Deno.test("Amazonの購入者メッセージのメールを読み取る", () => {
  const body = `amazon\nメッセージが届きました。\n注文番号: 249-8716707-4620661\nASIN: B076CBNM84\nメッセージ：\n\n  リモコンが動きません。\n交換できますか？\n\nメッセージを表示する\nケースを解決\nこのサービスは購入者とのコミュニケーションのためにのみ提供されています。`;
  const result = parseBuyerMessage("Amazonのカスタマー 米田 様からのお問い合わせ", body);
  assertEquals(result.buyerName, "米田");
  assertEquals(result.orderId, "249-8716707-4620661");
  assertEquals(result.asin, "B076CBNM84");
  assertEquals(result.message, "リモコンが動きません。\n交換できますか？");
});

Deno.test("注文番号や目印が無くても本文を残す", () => {
  const result = parseBuyerMessage("Amazonのカスタマー MIO 様からのお問い合わせ", "メッセージ：\n00\nメッセージを表示する");
  assertEquals(result.buyerName, "MIO");
  assertEquals(result.orderId, null);
  assertEquals(result.message, "00");
  assertEquals(parseBuyerMessage("件名", "本文だけ").message, "本文だけ");
});

Deno.test("実際のメールの形（線で囲まれた本文）を読み取る", () => {
  const body = "メッセージが届きました。\n\n\n------------- メッセージ： -------------\n\n00\n\n------------- メッセージはここまで -------------\n\nこのメールはお役に立ちましたか？ https://example.com\n\nケースを解決 https://example.com";
  const result = parseBuyerMessage("Amazonのカスタマー MIO  様からのお問い合わせ", body);
  assertEquals(result.buyerName, "MIO");
  assertEquals(result.message, "00");
});
