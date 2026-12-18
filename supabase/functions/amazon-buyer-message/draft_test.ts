import { assertEquals } from "jsr:@std/assert@1";
import { draftRequestBody, makeDraft, readDraft } from "./draft.ts";

const ok = (reply: string) => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ reply }) }] } }] });

Deno.test("Geminiの答えから返信文を取り出す", () => {
  assertEquals(readDraft(ok("峰松様\nお問い合わせありがとうございます。")), "峰松様\nお問い合わせありがとうございます。");
  assertEquals(readDraft({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{}" }] } }] }), null);
  assertEquals(readDraft(ok("<script>")), null);
  assertEquals(readDraft(ok("")), null);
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
