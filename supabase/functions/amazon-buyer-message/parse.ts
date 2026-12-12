// 2026-12-13 Amazonの「Amazonのカスタマー ○○ 様からのお問い合わせ」メールから、購入者名・注文番号・ASIN・本文を取り出す。
export interface ParsedBuyerMessage { buyerName: string | null; orderId: string | null; asin: string | null; message: string }

const ORDER = /\b(\d{3}-\d{7}-\d{7})\b/;
const ASIN = /\bASIN\s*[:：]?\s*([A-Z0-9]{10})\b/;
// 本文の終わりの目印（ボタンの文字や決まり文句）
const ENDS = ['メッセージを表示する', 'ケースを解決', 'あやしげなアクティビティ', 'このサービスは購入者とのコミュニケーション', '-----'];

export function parseBuyerMessage(subject: string, body: string): ParsedBuyerMessage {
  const name = subject.match(/Amazonのカスタマー\s*(.+?)\s*様から/);
  const text = body.replace(/\r\n?/g, '\n');
  let message = text;
  const start = text.search(/メッセージ\s*[:：]/);
  // 実際のメールは「------------- メッセージ： -------------」本文「------------- メッセージはここまで」の形（2026-12-13）
  if (start >= 0) message = text.slice(start).replace(/^メッセージ\s*[:：][\s-]*/, '');
  let end = message.length;
  for (const mark of ENDS) {
    const at = message.indexOf(mark);
    if (at >= 0 && at < end) end = at;
  }
  message = message.slice(0, end).split('\n').map((line) => line.trim()).filter(Boolean).join('\n').trim();
  return {
    buyerName: name?.[1]?.trim() || null,
    orderId: text.match(ORDER)?.[1] ?? subject.match(ORDER)?.[1] ?? null,
    asin: text.match(ASIN)?.[1] ?? null,
    message: (message || text.trim()).slice(0, 4000),
  };
}
