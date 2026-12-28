// 2026-12-29 アスクルの「ご注文ありがとうございました」「商品発送のお知らせ」のメールを読み、経費の行を作る。
// 注文メール（HTMLだけ）に単価・数量・配送料・注文者、発送メール（文字だけ）に納品書番号・発送した商品と数量がある。
// 2つは「オーダー管理番号」でつながる。経費は発送ごと（納品書番号ごと）に作る（CSV取り込みと同じ数え方・同じ日付）。
// 形は 2026-11-10〜12-24 に届いた注文10通・発送14通と、CSVから入った経費の全件で確かめた。
import { findAskulDeliveryAssignee, findAskulOrderer, shortAskulName } from "../../../packages/shared/src/askulCsv.ts";

export type OrderLine = { code: string; item: string; price: number; quantity: number; amount: number; orderer: string };
export type MailOrder = {
  orderNo: string; orderKey: string; orderedAt: string; fee: number; address: string; lines: OrderLine[];
};
export type ShipmentLine = { code: string; quantity: number };
export type MailShipment = { orderKey: string; noteNo: string; shippedOn: string; lines: ShipmentLine[] };
export type AskulMail =
  | { kind: "order"; orders: MailOrder[] }
  | { kind: "shipment"; shipment: MailShipment }
  | { kind: "attention" }   // 取消・返品・欠品など。経費は動かさず、管理者に知らせる
  | { kind: "unreadable" }  // 注文・発送のはずなのに読めない。管理者に知らせる
  | { kind: "other" };

/** Gmail（mx.google.com）の確かめの結果で、送り主が本物のアスクルか見る（card-bill-mail と同じ考え方）。 */
export function authenticated(authResults: string): boolean {
  const text = authResults.replace(/\s+/g, " ").toLowerCase().trim();
  if (!text.startsWith("mx.google.com")) return false;
  const domain = text.match(/dmarc=pass\b[^;]*?header\.from=([a-z0-9.-]+)/)?.[1] ?? "";
  return domain === "askul.co.jp" || domain.endsWith(".askul.co.jp");
}

const ENTITY: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", yen: "¥" };
function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITY[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** HTMLを、項目ごとに1行の文字にする。商品名の中の空白はCSVと同じ数のまま残す。 */
export function htmlLines(html: string): string[] {
  return decode(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    // タグの外の改行と字下げは、HTMLでは空白1つと同じ
    .replace(/ *[\r\n\t][ \r\n\t]*/g, " ")
    .replace(/<br\b[^>]*>|<\/?(?:p|div|tr|td|th|li|ul|h\d|table|tbody|dt|dd|dl)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .split("\n").map((line) => line.replace(/\u00a0/g, " ").replace(/^[\s\u3000]+|[\s\u3000]+$/g, "")).filter(Boolean);
}

const nfkc = (text: string) => text.normalize("NFKC").trim();
/** 「￥2,980」だけの行を読む。値引きなどの形（-¥100）は読まない。 */
function yen(text: string | undefined): number | null {
  const digits = nfkc(text ?? "").match(/^[¥\\]?\s*(\d{1,3}(?:,\d{3})+|\d{1,8})(?:円)?$/)?.[1];
  return digits ? Number(digits.replaceAll(",", "")) : null;
}
function count(text: string | undefined): number | null {
  const digits = nfkc(text ?? "").match(/^\d{1,5}$/)?.[0];
  return digits && Number(digits) > 0 ? Number(digits) : null;
}
function jstIso(parts: RegExpMatchArray | null): string | null {
  if (!parts) return null;
  const [y, mo, d, h, mi, s] = parts.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return null;
  return new Date(date.getTime() - 9 * 3600_000).toISOString();
}

export function parseOrder(lines: string[]): MailOrder[] | null {
  // 見出しの値は、同じ行の後ろか次の行にある
  const valueAt = (index: number, label: string) => {
    const text = nfkc(lines[index]!), head = nfkc(label);
    if (text === head) return { value: lines[index + 1], next: index + 2 };
    return text.startsWith(head + " ") ? { value: text.slice(head.length).trim(), next: index + 1 } : null;
  };
  const valueAfter = (from: number, to: number, label: string) => {
    for (let i = from; i < to; i++) { const found = valueAt(i, label); if (found) return found.value; }
    return undefined;
  };
  const orderNo = nfkc(valueAfter(0, lines.length, "ご注文番号：") ?? "");
  const orderedAt = jstIso(nfkc(valueAfter(0, lines.length, "ご注文受付日時：") ?? "")
    .match(/^(\d{4})年(\d{1,2})月(\d{1,2})日(\d{1,2})時(\d{1,2})分(\d{1,2})秒$/));
  if (!/^\d{6,30}$/.test(orderNo) || !orderedAt) return null;
  const starts: number[] = [];
  lines.forEach((line, index) => { if (/^オーダー管理番号:/.test(nfkc(line))) starts.push(index); });
  const end = lines.findIndex((line) => /万一、在庫切れ/.test(line));
  if (!starts.length || end < starts.at(-1)!) return null;
  const destination = lines.findIndex((line) => line === "お届け先情報");
  const address = destination < 0 ? "" : lines.slice(destination, starts[0]).find((line) => line.startsWith("〒")) ?? "";
  const orders: MailOrder[] = [];
  for (const [index, start] of starts.entries()) {
    const stop = starts[index + 1] ?? end;
    const orderKey = nfkc(lines[start]!).replace(/^オーダー管理番号:\s*/, "");
    const items: number[] = [];
    for (let i = start; i < stop; i++) if (valueAt(i, "お申込番号：")) items.push(i);
    const head = items[0] ?? stop;
    const goods = yen(valueAfter(start, head, "- 商品代金小計"));
    const fee = yen(valueAfter(start, head, "- 配送料"));
    const total = yen(valueAfter(start, head, "ご注文小計"));
    if (!/^[A-Z0-9]{6,40}$/.test(orderKey) || !items.length || goods === null || fee === null || total === null) return null;
    const read: OrderLine[] = [];
    for (const [at, from] of items.entries()) {
      const to = items[at + 1] ?? stop;
      const found = valueAt(from, "お申込番号：")!;
      const code = nfkc(found.value ?? "");
      const item = lines[found.next] ?? "";
      const price = yen(valueAfter(from, to, "販売価格（税込）"));
      const quantity = count(valueAfter(from, to, "注文数量"));
      const amount = yen(valueAfter(from, to, "小計（税込）"));
      const orderer = valueAfter(from, to, "注文者：") ?? "";
      if (!/^[A-Z0-9-]{3,20}$/.test(code) || !item || item.length > 200 || price === null || quantity === null || amount === null
          || price * quantity !== amount) return null;
      read.push({ code, item, price, quantity, amount, orderer: orderer.slice(0, 80) });
    }
    // 値引きなど、読んでいない項目があると合計が合わない。合わないときは経費に入れずに知らせる。
    if (read.reduce((sum, line) => sum + line.amount, 0) !== goods || goods + fee !== total) return null;
    orders.push({ orderNo, orderKey, orderedAt, fee, address, lines: read });
  }
  return new Set(orders.map((order) => order.orderKey)).size === orders.length ? orders : null;
}

const isoDay = (y: string, m: string, d: string) => {
  const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? iso : null;
};
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * 出荷日（経費の日付）。ふつうは発送メールが届いた日（日本時間）。
 * 発送メールが翌朝に届くことがある（2026-11-17 08:51 のメールは、CSVの出荷日が 11/16、お届け予定日が 11/17）。
 * お届け予定日がメールの日以前なら、その前の日を出荷日とする。注文した日より前にはしない。
 */
export function shippedOn(receivedAt: Date, orderedOn: string, deliveries: string[]): string {
  const mailed = new Date(receivedAt.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const earliest = [...deliveries].sort()[0];
  if (!earliest || earliest > mailed) return mailed;
  const before = addDays(earliest, -1);
  return before < orderedOn ? (orderedOn > mailed ? mailed : orderedOn) : before;
}

export function parseShipment(body: string, receivedAt: Date): MailShipment | null {
  const lines = body.replace(/\r/g, "").split("\n").map((line) => line.replace(/[\s\u3000]+$/g, ""));
  const field = (label: string) => {
    const found = lines.map((line) => nfkc(line)).filter((line) => line.startsWith(label + ":"));
    return found.length === 1 ? found[0]!.slice(label.length + 1).trim() : "";
  };
  const orderKey = field("オーダー管理番号");
  const noteNo = field("納品書番号");
  const ordered = field("ご注文日時").match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})\s/);
  const orderedOn = ordered ? isoDay(ordered[1]!, ordered[2]!, ordered[3]!) : null;
  if (!/^[A-Z0-9]{6,40}$/.test(orderKey) || !/^[A-Z0-9-]{4,40}$/.test(noteNo) || !orderedOn) return null;
  const quantities = new Map<string, number>();
  const deliveries: string[] = [];
  let state: "out" | "head" | "in" = "out";
  let parcels = 0, sections = 0;
  for (const line of lines) {
    const text = nfkc(line);
    if (/^〔送り状No〕/.test(text)) parcels++;
    const delivery = text.match(/^〔お届予定日時〕\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/);
    const day = delivery ? isoDay(delivery[1]!, delivery[2]!, delivery[3]!) : null;
    if (day) deliveries.push(day);
    if (/^お申込番号\s+商品名\s+数量$/.test(text)) { state = "head"; continue; }
    if (/^-{20,}$/.test(text)) { if (state === "head") { state = "in"; sections++; } else state = "out"; continue; }
    if (state !== "in" || !text) continue;
    const row = text.match(/^([A-Z0-9-]{3,20})\s+(\S.*?)\s+(\d{1,5})$/);
    if (!row || Number(row[3]) < 1) return null;
    quantities.set(row[1]!, (quantities.get(row[1]!) ?? 0) + Number(row[3]));
  }
  if (state !== "out" || !quantities.size || sections !== parcels) return null;
  return {
    orderKey, noteNo, shippedOn: shippedOn(receivedAt, orderedOn, deliveries),
    lines: [...quantities].map(([code, quantity]) => ({ code, quantity })),
  };
}

export function parseAskulMail(subject: string, html: string, body: string, receivedAt: Date): AskulMail {
  if (/商品発送のお知らせ/.test(subject)) {
    const shipment = parseShipment(body, receivedAt);
    return shipment ? { kind: "shipment", shipment } : { kind: "unreadable" };
  }
  if (/ご注文ありがとうございました/.test(subject)) {
    const orders = parseOrder(htmlLines(html));
    return orders ? { kind: "order", orders } : { kind: "unreadable" };
  }
  return /取消|取り消し|取りやめ|キャンセル|返品|返金|欠品|在庫切れ|ご注文.*変更/.test(subject) ? { kind: "attention" } : { kind: "other" };
}

type Staff = { id: string; code: string; name: string };
type Profile = { staff_id: string; address: string };
export type StoredOrder = {
  order_no: string; order_key: string; ordered_at: string; fee: number; staff_id: string | null;
  lines: { code: string; item: string; price: number; quantity: number; amount: number; staff_id: string | null }[];
};

/** 担当者はCSV取り込みと同じ決まり：注文者があればその人（分からない名前なら未特定）、無ければお届け先の住所。住所そのものは保存しない。 */
export function storedOrder(order: MailOrder, staff: readonly Staff[], profiles: readonly Profile[]): StoredOrder {
  const byAddress = findAskulDeliveryAssignee(order.address, profiles);
  const staffOf = (orderer: string) => orderer.trim() ? findAskulOrderer([orderer], staff) : byAddress;
  const orderers = new Set(order.lines.map((line) => line.orderer.trim()).filter(Boolean));
  return {
    order_no: order.orderNo, order_key: order.orderKey, ordered_at: order.orderedAt, fee: order.fee,
    staff_id: orderers.size === 1 ? staffOf([...orderers][0]!) : byAddress,
    lines: order.lines.map(({ orderer, ...line }) => ({ ...line, staff_id: staffOf(orderer) })),
  };
}

export type ExpenseRow = {
  key: string; name: string; amount: number; staff_id: string | null; askul_item: string | null; askul_quantity: number | null;
};
export type PendingShipment = {
  note_no: string; lines: ShipmentLine[]; shipped_before: Record<string, number>; order: StoredOrder;
};

/** 1回の発送から経費の行を作る。注文と食い違うときは作らずに理由を返す。配送料は注文に1回だけ（DBが二重を止める）。 */
export function expenseRows(shipment: PendingShipment): { rows: ExpenseRow[] } | { problem: string } {
  const { order } = shipment;
  const rows: ExpenseRow[] = [];
  for (const { code, quantity } of shipment.lines) {
    const ordered = order.lines.filter((line) => line.code === code);
    if (!ordered.length) return { problem: `注文メールに無い商品があります（${code}）` };
    const total = ordered.reduce((sum, line) => sum + line.quantity, 0);
    if (quantity + (shipment.shipped_before[code] ?? 0) > total) return { problem: `注文より多く発送されています（${code}）` };
    const same = ordered.every((line) => line.price === ordered[0]!.price && line.staff_id === ordered[0]!.staff_id);
    if (!same && quantity !== total) return { problem: `同じ商品の注文が分かれていて金額を決められません（${code}）` };
    const parts = same
      ? [{ ...ordered[0]!, quantity, amount: ordered[0]!.price * quantity }]
      : ordered;
    for (const [index, part] of parts.entries()) {
      rows.push({
        key: index ? `${code}-${index + 1}` : code, name: shortAskulName(part.item, part.quantity), amount: part.amount,
        staff_id: part.staff_id, askul_item: part.item, askul_quantity: part.quantity,
      });
    }
  }
  if (order.fee > 0) {
    rows.push({ key: "送料", name: "アスクル運賃", amount: order.fee, staff_id: order.staff_id, askul_item: null, askul_quantity: null });
  }
  return { rows };
}
