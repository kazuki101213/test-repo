// 2026-12-23 カード会社の請求メールから、引き落とし日と金額を読む。
// 送り主（from）でカード会社を決める（セゾンのカード名には「アメリカン・エキスプレス」が入るので、名前では決めない）。
// 形は実際のメールで確かめた：セゾン（2026-11-19・12-20の「お支払金額のお知らせ」2種類）、PayPayカード（2026-12-22「請求金額のお知らせ」）。
// アメックスの「ご請求金額確定のご案内」には金額が無い。「口座振替のお知らせ」（2026-12-23に設定）の形はまだ見ていないので、
// 決まった言葉の近くに日付と金額があるときだけ読む（読めなければ取り込まない）。

export type CardGroup = "セゾン" | "PayPayカード" | "アメックス";
export interface CardBill {
  cardGroup: CardGroup;
  cardName: string;
  withdrawalDate: string; // YYYY-MM-DD
  prepareBy: string | null;
  amount: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const DATE = String.raw`(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日`;
const YEN = String.raw`([0-9０-９,，]+)\s*円`;

function toDate(m: RegExpMatchArray | null, at = 1): string | null {
  if (!m) return null;
  const y = Number(m[at]), mo = Number(m[at + 1]), d = Number(m[at + 2]);
  if (!(y >= 2020 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}
function toYen(text: string | undefined): number | null {
  if (!text) return null;
  const digits = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，]/g, "");
  if (!/^\d{1,9}$/.test(digits)) return null;
  return Number(digits);
}
/** 見出しの後ろ（記号と改行1つまでをはさんでよい）にある値を探す。別の行の別の項目まではまたがない（2026-12-23 Codexの指摘）。 */
const after = (label: string, value: string) => new RegExp(`${label}[】\\]:： ]*\\n?[】\\]:： ]*[^0-9０-９\\n年月日円]{0,12}?${value}`);

function groupOfDomain(domain: string): CardGroup | null {
  if (domain === "saisoncard.co.jp" || domain.endsWith(".saisoncard.co.jp")) return "セゾン";
  if (domain === "paypay-card.co.jp" || domain.endsWith(".paypay-card.co.jp")) return "PayPayカード";
  if (domain === "americanexpress.com" || domain.endsWith(".americanexpress.com") || domain === "aexp.com" || domain.endsWith(".aexp.com")) return "アメックス";
  return null;
}

export function cardGroupOf(from: string): CardGroup | null {
  const address = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  return groupOfDomain(address.split("@")[1] ?? "");
}

/**
 * Gmail（mx.google.com）が付けた Authentication-Results で、送り主が本物か確かめる（2026-12-23 Codexの指摘）。
 * DMARC が pass で、その header.from がカード会社のドメインのときだけ本物とする。From 欄だけを装ったメールは取り込まない。
 */
export function authenticated(authResults: string, group: CardGroup): boolean {
  const text = authResults.replace(/\s+/g, " ").toLowerCase();
  if (!text.trim().startsWith("mx.google.com")) return false;
  const domain = text.match(/dmarc=pass\b[^;]*?header\.from=([a-z0-9.-]+)/)?.[1];
  return !!domain && groupOfDomain(domain) === group;
}

export function parseCardBill(from: string, subject: string, body: string): CardBill | null {
  const group = cardGroupOf(from);
  if (!group) return null;
  const text = body.replace(/\r/g, "").replace(/[ \t\u3000]+/g, " ");
  if (group === "セゾン") {
    if (!/お支払金額のお知らせ/.test(subject)) return null;
    const date = toDate(text.match(after("お支払日", DATE)));
    const amount = toYen(text.match(after("お支払金額", YEN))?.[1]);
    if (!date || amount == null) return null;
    const card = text.match(/【対象カード】\s*\n?\s*([^\n]+)/)?.[1] ?? text.match(/お支払金額のお知らせ\s*\n?\s*(セゾン[^\n]*?カード)/)?.[1] ?? "セゾンカード";
    return { cardGroup: group, cardName: card.trim().slice(0, 80), withdrawalDate: date, prepareBy: toDate(text.match(after("口座へのご準備期日", DATE))), amount };
  }
  if (group === "PayPayカード") {
    // 「請求予定金額のお知らせ」は確定前なので取り込まない（確定のメールを使う）
    if (!/請求金額のお知らせ/.test(subject) || /予定/.test(subject)) return null;
    const date = toDate(text.match(after("支払い日", DATE)));
    // 2026-12-23 Apps Script の本文は「請求金額：223,245円（確定）」、HTMLから起こした本文は「確定 223,245円」の形
    const amount = toYen(text.match(new RegExp(`確定\\s*${YEN}`))?.[1] ?? text.match(new RegExp(`請求金額[：: ]*${YEN}\\s*[（(]確定[）)]`))?.[1]);
    if (!date || amount == null) return null;
    const card = text.match(/利用カード[：: ]*([^\n]+?)\s*(?:\n|支払い日)/)?.[1] ?? "PayPayカード";
    return { cardGroup: group, cardName: card.trim().slice(0, 80), withdrawalDate: date, prepareBy: null, amount };
  }
  // アメックス：「口座振替のお知らせ」だけ。金額の無い「ご請求金額確定のご案内」などは読まない。
  if (!/口座振替/.test(subject + text.slice(0, 400))) return null;
  const date = toDate(text.match(after("(?:口座)?振替日", DATE)));
  const amount = toYen(text.match(after("(?:口座)?振替金額", YEN))?.[1]);
  if (!date || amount == null) return null;
  // 同じ日に複数のアメックスがあっても別々に数えるよう、カード番号の下の桁で分ける
  const last = text.match(/下\s*[45]\s*桁[^0-9]{0,6}([0-9]{4,5})/)?.[1];
  return { cardGroup: group, cardName: last ? `アメックス ${last}` : "アメックス", withdrawalDate: date, prepareBy: null, amount };
}
