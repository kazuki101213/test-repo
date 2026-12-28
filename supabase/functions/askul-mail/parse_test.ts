import { assertEquals } from "jsr:@std/assert@1";
import { authenticated, expenseRows, type MailOrder, parseAskulMail, type PendingShipment, shippedOn, storedOrder } from "./parse.ts";

// 実際のメールの形（2026-11-10〜12-24に届いたもの）。名前・住所・番号は見本に置きかえた。
type Item = [code: string, name: string, price: number, quantity: number, orderer?: string];
const yen = (n: number) => "￥" + n.toLocaleString("en-US");
const p = (text: string) => `<td class="mail-grid_cell">\n   <p class="mail-text" style="margin:0">\n      ${text}\n   </p>\n</td>`;
const itemHtml = ([code, name, price, quantity, orderer]: Item) => `<table><tr>
  <td><p class="mail-text">\n        お申込番号：\n        <span class="mail-span" style="font-weight:bold">\n          ${code}\n        </span>\n      </p></td></tr>
  <tr><td><a href="https://www.askul.co.jp/p/${code}//?a=1&amp;b=2"><img src="x.jpg" alt="${name}"></a></td>
  ${p(`<a class="mail-textlink" href="x">\n        ${name}\n      </a>`)}</tr>
  <tr><th>${p("販売価格（税込）")}</th>${p(yen(price))}</tr><tr><th>${p("注文数量")}</th>${p(String(quantity))}</tr>
  <tr><th>${p("小計（税込）")}</th>${p(yen(price * quantity))}</tr>${orderer ? `<tr>${p("注文者：")}${p(orderer)}</tr>` : ""}</table>`;
const block = (key: string, items: Item[], fee: number, goods = items.reduce((sum, item) => sum + item[2] * item[3], 0)) =>
  `<p>オーダー管理番号：${key}</p><p>ご注文先サプライヤ：アスクル株式会社</p><table><tr>${p("- 商品代金小計")}${p(yen(goods))}</tr>
  <tr>${p("- 配送料")}${p(yen(fee))}</tr></table><h3>ご注文小計</h3><p>${yen(goods + fee)}</p>
  <p>お届け日：<span>2026年12月25日</span></p>${items.map(itemHtml).join("\n")}`;
const orderHtml = (blocks: string, no = "2000000000000001", at = "2026年12月22日10時42分12秒") => `<html><head><title>x</title><style>p{}</style></head><body>
  <p>\n ご注文番号：\n <span>\n ${no}\n </span></p><p>\n ご注文受付日時：\n <span>${at}</span></p><p>ご注文者名：<span>見本太郎</span></p>
  <h2>お届け先情報</h2><p>見本会社</p><p>見本花子 様</p><p>〒100-0000　東京都千代田区丸の内1-2-3</p><h2>ご注文商品およびお届け日</h2>
  ${blocks}<p>※万一、在庫切れ等がございました場合は、別途ご連絡をさせていただきます。</p><p>お申込番号：</p></body></html>`;
const ORDER = "【アスクル】ご注文ありがとうございました。（ご注文番号:2000000000000001）";
const WRAP: Item = ["640896", "「現場のチカラ」 プチプチ ライトプチ（R） 幅1200mm×42m巻 1巻 プチプチ オリジナル", 2980, 2, "見本花子"];
const TAPE: Item = ["5365908", "現場のチカラ 軽梱包用OPPテープ 0.05mm厚 幅48mm×長さ50m アスクル 1セット（10巻入） オリジナル", 1250, 1];
const WIPES: Item = ["682359", "ウェットティッシュ　ノンアルコール　シルコット純水99%　詰め替え　（58枚入）ユニ・チャーム", 206, 5];
const FILM: Item = ["AX17194", "ミニストレッチフィルム 厚さ15μ 替え用ラップ  1セット(5巻入) オリジナル", 1720, 1];

const DASH = "-".repeat(255);
const shipBody = (parcels: [string, [string, string, number][]][], extra = "") => ["見本太郎（会社名）", "", "■ 今回発送した商品", "=".repeat(255), `個口数： ${parcels.length}`, "=".repeat(255), "",
  ...parcels.flatMap(([day, rows], index) => [`${index + 1}）`, `〔送り状No〕24000000000${index}　【納品書同梱】`, `〔お届予定日時〕${day}`, "〔置き配〕指定無し", "〔配送業者〕ＡＳＫＵＬ　ＬＯＧＩＳＴ株式会社",
    DASH, "お申込番号 商品名 数量", DASH, ...rows.map(([code, name, n]) => `${code} 　　${name} 　　　　　${n}`), DASH, "■こちらから配送会社のお届け状況がご確認いただけます。", "https://example.invalid/?no=1", ""]),
  "■ ご注文情報", "お問い合わせ番号/部門ID：74000000", "ご注文日時：2026/12/22　10:42:12", "オーダー管理番号：TAAAAAAAAJXKOXUB", "納品書番号：81279751",
  "※納品書は、送り状に「納品書同梱」と表示された商品に同梱されます。", extra, "■ お届け先情報", "-".repeat(69), "住所：東京都千代田区丸の内1-2-3", "-".repeat(69)].join("\r\n");
const SHIP = "【アスクル】商品発送のお知らせ";
const at = new Date("2026-12-24T06:26:39Z");
const order = (html: string): MailOrder[] => { const mail = parseAskulMail(ORDER, html, "", at); return mail.kind === "order" ? mail.orders : []; };

Deno.test("注文メール：単価・数量・注文者・配送料を読む（商品名の空白はそのまま）", () => {
  const [read] = order(orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP, FILM], 0)));
  assertEquals(read, {
    orderNo: "2000000000000001", orderKey: "TAAAAAAAAJXKOXUB", orderedAt: "2026-12-22T01:42:12.000Z", fee: 0,
    address: "〒100-0000　東京都千代田区丸の内1-2-3",
    lines: [
      { code: "640896", item: WRAP[1], price: 2980, quantity: 2, amount: 5960, orderer: "見本花子" },
      { code: "AX17194", item: FILM[1], price: 1720, quantity: 1, amount: 1720, orderer: "" },
    ],
  });
  assertEquals(order(orderHtml(block("TAAAAAAAAJWYPHCU", [TAPE], 440)))[0]?.fee, 440);
});

Deno.test("注文メール：オーダー管理番号が2つに分かれていても、それぞれ読む", () => {
  const read = order(orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP], 0) + block("TAAAAAAAAJXKOXUC", [TAPE, WIPES], 330)));
  assertEquals(read.map((one) => [one.orderKey, one.lines.length, one.fee]), [["TAAAAAAAAJXKOXUB", 1, 0], ["TAAAAAAAAJXKOXUC", 2, 330]]);
});

Deno.test("注文メール：値引きなどで合計が合わない・読めない形は、経費にせず知らせる", () => {
  assertEquals(parseAskulMail(ORDER, orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP], 0, 5460)), "", at).kind, "unreadable");
  assertEquals(parseAskulMail(ORDER, orderHtml(block("TAAAAAAAAJXKOXUB", [["640896", "x", 2980, 0]], 0)), "", at).kind, "unreadable");
  assertEquals(parseAskulMail(ORDER, "", "テキスト形式の注文メール", at).kind, "unreadable");
});

Deno.test("発送メール：2つの箱に分かれた同じ商品は足し、納品書番号と出荷日を読む", () => {
  const mail = parseAskulMail(SHIP, "", shipBody([["2026/12/25", [["640896", WRAP[1], 1]]], ["2026/12/25", [["640896", WRAP[1], 1], ["AX17194", FILM[1], 1]]]]), at);
  assertEquals(mail, { kind: "shipment", shipment: {
    orderKey: "TAAAAAAAAJXKOXUB", noteNo: "81279751", shippedOn: "2026-12-24", lines: [{ code: "640896", quantity: 2 }, { code: "AX17194", quantity: 1 }],
  } });
  assertEquals(parseAskulMail(SHIP + "（送信専用）", "", shipBody([["2026/12/25", [["640896", WRAP[1], 1]]]]), at).kind, "shipment");
});

Deno.test("発送メール：読めない行・番号が2つある形は、経費にせず知らせる", () => {
  assertEquals(parseAskulMail(SHIP, "", shipBody([["2026/12/25", [["640896", WRAP[1], 1]]]]).replace(/ 　+1\r\n/, "\r\n"), at).kind, "unreadable");
  assertEquals(parseAskulMail(SHIP, "", shipBody([["2026/12/25", [["640896", WRAP[1], 1]]]], "納品書番号：81279752"), at).kind, "unreadable");
  assertEquals(parseAskulMail(SHIP, "", "", at).kind, "unreadable");
});

Deno.test("出荷日：ふつうはメールの日。翌朝に届いたメールはお届け予定日の前の日（CSVの出荷日と同じ）", () => {
  assertEquals(shippedOn(new Date("2026-12-24T06:26:39Z"), "2026-12-22", ["2026-12-25"]), "2026-12-24");
  assertEquals(shippedOn(new Date("2026-11-16T23:51:29Z"), "2026-11-15", ["2026-11-17"]), "2026-11-16"); // 納品書 75298843 はCSVで 11/16
  assertEquals(shippedOn(new Date("2026-12-21T00:02:35Z"), "2026-12-19", ["2026-12-22"]), "2026-12-21"); // 納品書 80800890 はCSVで 12/21
  assertEquals(shippedOn(new Date("2026-12-22T03:00:00Z"), "2026-12-22", ["2026-12-22"]), "2026-12-22"); // 当日のお届け
  assertEquals(shippedOn(new Date("2026-12-22T03:00:00Z"), "2026-12-20", []), "2026-12-22");
});

Deno.test("取消・返品は知らせるだけ。配達のお知らせ・広告は何もしない", () => {
  assertEquals(parseAskulMail("【アスクル】ご注文取消しのお知らせ", "", "", at).kind, "attention");
  assertEquals(parseAskulMail("【アスクル】返品受付のお知らせ", "", "", at).kind, "attention");
  assertEquals(parseAskulMail("【ASKUL】お荷物の配達が完了しました", "", "", at).kind, "other");
});

const staff = [{ id: "a", code: "AA", name: "見本太郎" }, { id: "h", code: "HH", name: "見本 花子" }];
const profiles = [{ staff_id: "a", address: "東京都千代田区丸の内1-2-3" }];
const pending = (orders: MailOrder[], lines: [string, number][], shipped_before: Record<string, number> = {}): PendingShipment =>
  ({ note_no: "81279751", lines: lines.map(([code, quantity]) => ({ code, quantity })), shipped_before, order: storedOrder(orders[0]!, staff, profiles) });

Deno.test("担当者は注文者が先、無ければ住所。知らない注文者は未特定。住所は保存する形に入れない", () => {
  const read = order(orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP, TAPE, ["1953170", "箱", 100, 1, "退職者"]], 330)));
  const stored = storedOrder(read[0]!, staff, profiles);
  assertEquals(stored.lines.map((line) => line.staff_id), ["h", "a", null]);
  assertEquals(stored.staff_id, "a"); // 注文者が1人に決まらない送料は住所
  assertEquals(JSON.stringify(stored).includes("千代田"), false);
});

Deno.test("経費の行：短い名前・出荷した数だけの金額・配送料", () => {
  const read = order(orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP, WIPES], 330)));
  assertEquals(expenseRows(pending(read, [["640896", 2]])), { rows: [
    { key: "640896", name: "プチプチ 1200mm×42m×2", amount: 5960, staff_id: "h", askul_item: WRAP[1], askul_quantity: 2 },
    { key: "送料", name: "アスクル運賃", amount: 330, staff_id: "h", askul_item: null, askul_quantity: null },
  ] });
  const part = expenseRows(pending(read, [["682359", 2]], { "682359": 3 }));
  assertEquals("rows" in part && part.rows[0], { key: "682359", name: "ウェットティッシュ（2個）", amount: 412, staff_id: "a", askul_item: WIPES[1], askul_quantity: 2 });
});

Deno.test("注文と食い違う発送は経費にしない（注文に無い商品・注文より多い数）", () => {
  const read = order(orderHtml(block("TAAAAAAAAJXKOXUB", [WRAP], 0)));
  assertEquals("problem" in expenseRows(pending(read, [["999999", 1]])), true);
  assertEquals("problem" in expenseRows(pending(read, [["640896", 1]], { "640896": 2 })), true);
});

Deno.test("送り主が本物か：Gmailの DMARC の結果で確かめる", () => {
  const good = "mx.google.com;\n dkim=pass header.i=@askul.co.jp header.s=x;\n spf=pass smtp.mailfrom=x@webmail.askul.co.jp;\n dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=askul.co.jp";
  assertEquals(authenticated(good), true);
  assertEquals(authenticated(good.replace("dmarc=pass", "dmarc=fail")), false);
  assertEquals(authenticated("mx.google.com; dmarc=pass header.from=askul.co.jp.evil.example"), false);
  assertEquals(authenticated("mx.google.com; dmarc=pass header.from=notaskul.co.jp"), false);
  assertEquals(authenticated("evil.example; dmarc=pass header.from=askul.co.jp"), false);
  assertEquals(authenticated(""), false);
});
