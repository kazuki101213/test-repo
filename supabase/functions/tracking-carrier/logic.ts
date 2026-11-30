// 2026-11-30 ユーザー指示：追跡番号の「↗」を押すと、配送業者（ヤマト・日本郵便・佐川）を自動で判断して、
// その会社の追跡ページを開く。番号の形では業者を見分けられない（3社とも12桁・同じ確認数字の計算）うえ、
// 同じ番号が別の会社に別の荷物として残っていることもある（例：ヤマトの番号が日本郵便の1か月前の荷物にも一致）。
// そのため、3社の結果ページを読み、記録があって、しかも日付が仕入日に近い会社を選ぶ。
export type Carrier = 'yamato' | 'japanpost' | 'sagawa';
export const carriers: Carrier[] = ['yamato', 'japanpost', 'sagawa'];

export function carrierUrl(carrier: Carrier, no: string): string {
  if (carrier === 'yamato') return `https://jizen.kuronekoyamato.co.jp/jizen/servlet/crjz.b.NQ0010?id=${no}`;
  if (carrier === 'japanpost') return `https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1=${no}&searchKind=S002&locale=ja`;
  return `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${no}`;
}

export function trackingDigits(value: unknown): string | null {
  const digits = String(value ?? '').replace(/[\s\-ー－]/g, '');
  return /^\d{10,14}$/.test(digits) ? digits : null;
}

function plain(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

/** 月日だけの日付に、今日から見て一番近い年を付ける。 */
function withYear(month: number, day: number, today: Date): string {
  const y = today.getUTCFullYear();
  const best = [y - 1, y, y + 1].map(year => new Date(Date.UTC(year, month - 1, day)))
    .sort((a, b) => Math.abs(a.getTime() - today.getTime()) - Math.abs(b.getTime() - today.getTime()))[0];
  return best.toISOString().slice(0, 10);
}

export type Result = { found: boolean; firstDate: string | null };

/** 結果ページから「記録があるか」と最初の日付（受付・発送の日）を読む。 */
export function readResult(carrier: Carrier, html: string, today = new Date()): Result {
  const text = plain(html);
  if (carrier === 'yamato') {
    if (/伝票番号未登録|伝票番号誤り|お問い合わせいただいた伝票番号は/.test(text) || !/1件目/.test(text)) return { found: false, firstDate: null };
    const m = text.match(/(\d{1,2})月(\d{1,2})日\s*\d{1,2}:\d{2}/);
    return { found: true, firstDate: m ? withYear(Number(m[1]), Number(m[2]), today) : null };
  }
  if (carrier === 'japanpost') {
    if (/見つかりません|お問い合わせ番号の誤り/.test(text) || !/履歴情報/.test(text)) return { found: false, firstDate: null };
    const m = text.match(/(\d{4})\/(\d{2})\/(\d{2})\s+\d{2}:\d{2}/);
    return { found: true, firstDate: m ? `${m[1]}-${m[2]}-${m[3]}` : null };
  }
  if (/該当なし|登録されておりません/.test(text) || !/最新荷物状況/.test(text)) return { found: false, firstDate: null };
  const shipped = text.match(/出荷日\s*(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (shipped) return { found: true, firstDate: `${shipped[1]}-${shipped[2].padStart(2, '0')}-${shipped[3].padStart(2, '0')}` };
  const m = text.match(/(\d{1,2})\/(\d{1,2})\s+\d{1,2}:\d{2}/);
  return { found: true, firstDate: m ? withYear(Number(m[1]), Number(m[2]), today) : null };
}

const days = (a: string, b: string) => (Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;

/**
 * 記録があった会社の中から選ぶ。基準日（仕入日、無ければ今日）の3日前〜40日後に受け付けた記録だけを数え、
 * 1社ならその会社、複数なら基準日に一番近い会社。日付が読めない記録は、ほかに記録が無いときだけ使う。
 */
export function chooseCarrier(results: ({ carrier: Carrier } & Result)[], baseDate: string): { carrier: Carrier; firstDate: string | null } | null {
  const found = results.filter(r => r.found);
  const near = found.filter(r => r.firstDate !== null && days(r.firstDate, baseDate) >= -3 && days(r.firstDate, baseDate) <= 40)
    .sort((a, b) => Math.abs(days(a.firstDate!, baseDate)) - Math.abs(days(b.firstDate!, baseDate)));
  if (near.length) return { carrier: near[0].carrier, firstDate: near[0].firstDate };
  if (found.length === 1 && found[0].firstDate === null) return { carrier: found[0].carrier, firstDate: null };
  return null;
}
