import { assertEquals } from "jsr:@std/assert@1";
import { AMAZON_CONTACT_URL, draftRequestBody, makeDraft, readDraft } from "./draft.ts";

const ok = (reply: string) => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ reply }) }] } }] });

Deno.test("Geminiの答えから返信文を取り出す", () => {
  assertEquals(readDraft(ok("峰松様\nお問い合わせありがとうございます。")), "峰松様\nお問い合わせありがとうございます。");
  assertEquals(readDraft({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{}" }] } }] }), null);
  assertEquals(readDraft(ok("<script>")), null);
  assertEquals(readDraft(ok("")), null);
});

Deno.test("決まった事実から外れた答えは使わない", () => {
  assertEquals(readDraft(ok("様\n1年間の保証がございます。")), null);
  assertEquals(readDraft(ok("様\n詳しくは https://example.com をご覧ください。")), null);
  assertEquals(readDraft(ok("様\n1,000円お値引きします。")), null);
  assertEquals(readDraft(ok("様\nお電話は 090-1234-5678 まで。")), null);
  assertEquals(readDraft(ok("様\n新品と交換します。")), null);
  assertEquals(readDraft(ok("様\n本日発送いたします。")), null);
  assertEquals(readDraft(ok("様\nリモコンが付属しております。")), null);
  assertEquals(readDraft(ok("様\n動作確認済みです。")), null);
  assertEquals(readDraft(ok("峰松様\n中古品のため、メーカー保証や当店独自の保証はございません。商品到着後30日以内であれば、Amazonの注文履歴から返品・返金の手続きができます。")), "峰松様\n中古品のため、メーカー保証や当店独自の保証はございません。商品到着後30日以内であれば、Amazonの注文履歴から返品・返金の手続きができます。");
});

Deno.test("送るデータに社内の情報を入れない", () => {
  const body = draftRequestBody({ buyerName: "峰松", message: "保証はありますか？", modelNo: "DMR-BCW560", title: "DMR-BCW560", condition: "良い" });
  const data = JSON.parse(body.contents[0].parts[0].text);
  assertEquals(Object.keys(data), ["購入者名", "購入者からのメッセージ", "商品の型番", "商品名", "商品の状態"]);
});

Deno.test("鍵が無い・失敗のときは下書きなし", async () => {
  assertEquals(await makeDraft({ buyerName: null, message: "質問" }, {}), null);
  const failing = (() => Promise.resolve(new Response("x", { status: 500 }))) as unknown as typeof fetch;
  assertEquals(await makeDraft({ buyerName: null, message: "質問" }, { key: "k" }, failing), null);
  const good = (() => Promise.resolve(new Response(JSON.stringify(ok("様\n返信"))))) as unknown as typeof fetch;
  assertEquals(await makeDraft({ buyerName: null, message: "質問" }, { key: "k" }, good), "様\n返信");
});

Deno.test("FBAの返品案内：Amazonのお問い合わせページのURLだけは使える", () => {
  const good = "岡野様\n\n当店から交換品をお送りできません。\n\n【Amazonカスタマーサービス】\n" + AMAZON_CONTACT_URL;
  assertEquals(readDraft(ok(good)), good);
  assertEquals(readDraft(ok(good + "\nhttps://example.com")), null);
  assertEquals(readDraft(ok(good + "\n0120-999-373")), null);
  assertEquals(readDraft(ok("様\nhttps://www.amazon.co.jp/evil")), null);
  assertEquals(readDraft(ok(good + "\nｈｔｔｐｓ：／／ｅｘａｍｐｌｅ．ｃｏｍ")), null);
  assertEquals(readDraft(ok(good + "\nexample\u200B.com")), null);
  assertEquals(readDraft(ok(good + "\n０１２０−９９９−３７３")), null);
});

Deno.test("発送の情報を渡す", () => {
  const fba = JSON.parse(draftRequestBody({ buyerName: "岡野", message: "色が違います", fba: true }).contents[0].parts[0].text);
  assertEquals(fba["発送"], "Amazonの配送センター");
  const self = JSON.parse(draftRequestBody({ buyerName: "岡野", message: "色が違います", fba: false }).contents[0].parts[0].text);
  assertEquals(self["発送"], "当店から発送");
  const none = JSON.parse(draftRequestBody({ buyerName: "岡野", message: "質問" }).contents[0].parts[0].text);
  assertEquals("発送" in none, false);
});
