import { assertEquals } from "jsr:@std/assert@1";
import { authenticated, cardGroupOf, parseCardBill } from "./parse.ts";

// 実際のメールの形（2026-11-19・12-20・12-22に届いたもの。名前・口座は除いた）
const SAISON_TEXT = `こちらのメールはお支払いに関する大切なご連絡です。
◆━━━━━━━━━━━━━━━━━━
【対象カード】
セゾンプラチナビジネス・アメリカンエキスプレスカード
【お支払日】
2026年12月4日(金)
【口座へのご準備期日】
2026年12月3日(木)
【お支払金額】
43,600円
＜今月のお支払金額を変更したい方へ＞`;
const SAISON_HTML_AS_TEXT = `お支払金額のお知らせ セゾンプラチナ・アメリカン・エキスプレス・カード お支払日 2027年1月4日(月) 口座へのご準備期日 2026年12月30日(水) お支払金額 747777円 今月のお支払金額を変更したい方へ`;
const PAYPAY = `2026年12月 請求金額のお知らせ
確定 223,245 円
利用カード PayPayカード（Visa）
支払い日 2026年12月28日（月）
支払い口座 ○○銀行`;
const AMEX_CONFIRMED = `ご請求金額確定のご案内 ご請求金額が確定しましたので、マイアカウントへ ログインのうえ、ご確認ください。 「口座振替のお知らせ」も合わせてご利用ください。`;

Deno.test("送り主でカード会社を決める（名前に「アメリカン・エキスプレス」が入るセゾンをアメックスにしない）", () => {
  assertEquals(cardGroupOf("セゾンカード <namr@mail.saisoncard.co.jp>"), "セゾン");
  assertEquals(cardGroupOf("PayPayカード <paypaycard-info@mail.paypay-card.co.jp>"), "PayPayカード");
  assertEquals(cardGroupOf("American Express <alerts@welcome.americanexpress.com>"), "アメックス");
  assertEquals(cardGroupOf("偽物 <info@saisoncard.co.jp.example.com>"), null);
  assertEquals(cardGroupOf("x <a@notamericanexpress.com>"), null);
});

Deno.test("セゾン：テキストの形とHTMLの形の両方", () => {
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "12月お支払金額のお知らせ", SAISON_TEXT), {
    cardGroup: "セゾン", cardName: "セゾンプラチナビジネス・アメリカンエキスプレスカード",
    withdrawalDate: "2026-12-04", prepareBy: "2026-12-03", amount: 43600,
  });
  const html = parseCardBill("<namr@mail.saisoncard.co.jp>", "1月お支払金額のお知らせ", SAISON_HTML_AS_TEXT);
  assertEquals(html?.withdrawalDate, "2027-01-04");
  assertEquals(html?.prepareBy, "2026-12-30");
  assertEquals(html?.amount, 747777);
  assertEquals(html?.cardName, "セゾンプラチナ・アメリカン・エキスプレス・カード");
  // ログインのお知らせなどは読まない
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "【セゾンカード】Netアンサーログインのお知らせ", SAISON_TEXT), null);
});

Deno.test("PayPayカード：確定の額だけ。予定のメールは読まない", () => {
  assertEquals(parseCardBill("<paypaycard-info@mail.paypay-card.co.jp>", "12月の請求金額のお知らせ", PAYPAY), {
    cardGroup: "PayPayカード", cardName: "PayPayカード（Visa）", withdrawalDate: "2026-12-28", prepareBy: null, amount: 223245,
  });
  assertEquals(parseCardBill("<paypaycard-info@mail.paypay-card.co.jp>", "12月の請求予定金額のお知らせ", PAYPAY), null);
  assertEquals(parseCardBill("<paypaycard-info@mail.paypay-card.co.jp>", "【2枚目のカード】国際ブランドを広げて", PAYPAY), null);
});

Deno.test("アメックス：金額の無い「ご請求金額確定」は読まず、口座振替のお知らせの日付と金額を読む", () => {
  assertEquals(parseCardBill("<AmericanExpress@welcome.americanexpress.com>", "ご請求金額確定のご案内", AMEX_CONFIRMED), null);
  const bill = parseCardBill("<alerts@welcome.americanexpress.com>", "口座振替のお知らせ",
    "カード番号（下5桁）: 41004 口座振替日：2027年1月26日(火) 口座振替金額：1,234,567円");
  assertEquals(bill, { cardGroup: "アメックス", cardName: "アメックス 41004", withdrawalDate: "2027-01-26", prepareBy: null, amount: 1234567 });
});

Deno.test("ありえない日付・金額は読まない", () => {
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "お支払金額のお知らせ", "お支払日 2026年2月30日 お支払金額 100円"), null);
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "お支払金額のお知らせ", "お支払日 2026年2月3日 お支払金額 1,234,567,890円"), null);
});

Deno.test("金額が無いときに、後ろの日付や別の項目の数字を金額として読まない", () => {
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "お支払金額のお知らせ", "お支払金額\nお支払日 2026年12月4日\nご利用件数 3件 100円"), null);
  assertEquals(parseCardBill("<namr@mail.saisoncard.co.jp>", "お支払金額のお知らせ", "お支払金額 未確定\n\n\nお支払日\n2026年12月4日 5,000円"), null);
});

Deno.test("送り主が本物か：Gmailの DMARC の結果で確かめる", () => {
  const saison = "mx.google.com;\n dkim=pass header.i=@mail.saisoncard.co.jp header.s=s1;\n spf=pass smtp.mailfrom=x@em7896.mail.saisoncard.co.jp;\n dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=mail.saisoncard.co.jp";
  assertEquals(authenticated(saison, "セゾン"), true);
  assertEquals(authenticated(saison, "アメックス"), false);
  assertEquals(authenticated(saison.replace("dmarc=pass", "dmarc=fail"), "セゾン"), false);
  assertEquals(authenticated("mx.google.com; dmarc=pass header.from=saisoncard.co.jp.evil.example", "セゾン"), false);
  assertEquals(authenticated("evil.example; dmarc=pass header.from=mail.saisoncard.co.jp", "セゾン"), false);
  assertEquals(authenticated("", "セゾン"), false);
});

Deno.test("PayPayカード：Apps Script の本文（請求金額：N円（確定））も読む。仮確定（予定）は読まない", () => {
  const body = "2026年12月の請求金額のお知らせ\n――――――――\n請求金額：223,245円（確定）\n――――――――\n利用カード：PayPayカード（Visa）\n支払い日：2026年12月28日（月）\n支払い口座：楽天銀行";
  assertEquals(parseCardBill("<paypaycard-info@mail.paypay-card.co.jp>", "12月の請求金額のお知らせ", body), {
    cardGroup: "PayPayカード", cardName: "PayPayカード（Visa）", withdrawalDate: "2026-12-28", prepareBy: null, amount: 223245,
  });
  assertEquals(parseCardBill("<paypaycard-info@mail.paypay-card.co.jp>", "12月の請求金額のお知らせ", body.replace("（確定）", "（仮確定）")), null);
});

Deno.test("セゾン：Apps Script の本文（見出しの後ろで改行、CRLF）を読む", () => {
  const body = "長部　一輝 様\r\nこちらのメールはお支払いに関する大切なご連絡です。\r\n次回のお支払金額をお知らせいたします。\r\n\r\n◆――――\r\n\r\nいつもご利用いただきありがとうございます。\r\n【対象カード】\r\nセゾンプラチナ・アメリカン・エキスプレス・カード\r\n【お支払日】\r\n2027年1月4日(月)\r\n【口座へのご準備期日】\r\n2026年12月30日(水)\r\n【お支払金額】\r\n747,777円\r\n\r\n<今月のお支払金額を変更したい方へ>";
  assertEquals(parseCardBill("\"セゾンカード\" <namr@mail.saisoncard.co.jp>", "1月お支払金額のお知らせ", body), {
    cardGroup: "セゾン", cardName: "セゾンプラチナ・アメリカン・エキスプレス・カード", withdrawalDate: "2027-01-04", prepareBy: "2026-12-30", amount: 747777,
  });
});

Deno.test("アメックス：見出しの次の行に値がある形（口座振替金額／314,408 円、口座振替日／2026年12月28日）", () => {
  const body = "「オンライン・サービス」にログインして口座振替金額をご確認ください。\n次回の口座振替情報をお知らせいたします。\n次回口座振替情報:\nカード番号（下5桁）\n41004\n口座振替金額\n314,408 円\n口座振替日\n2026年12月28日\n※本Eメールは送信専用Eメールアドレスから配信されています。";
  assertEquals(parseCardBill("American Express <AmericanExpress@welcome.americanexpress.com>", "【American Express】次回口座振替のお知らせ", body), {
    cardGroup: "アメックス", cardName: "アメックス 41004", withdrawalDate: "2026-12-28", prepareBy: null, amount: 314408,
  });
});
