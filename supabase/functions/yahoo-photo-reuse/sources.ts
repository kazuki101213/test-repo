// 2026-12-24 ユーザー指示：「メーカー×ヤフオク(写真転用)」で、仕入れ先の出品写真をそのまま使う。
// ここは仕入れ先の出品ページのURLと写真URLの読み取りだけ（ネットにはつながない純粋な処理）。
// おすすめ欄などほかの商品の写真を拾わないよう、サイトごとに「その出品の写真」と分かる場所だけを読む。
export type Source = { site: 'ヤフオク' | 'メルカリ' | 'Yahoo!フリマ' | 'ラクマ'; id: string; page: string };

export function listingSource(url: string | null | undefined): Source | null {
  if (!url) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
  const host = parsed.hostname, path = parsed.pathname;
  let m: RegExpMatchArray | null;
  if (['auctions.yahoo.co.jp', 'page.auctions.yahoo.co.jp'].includes(host) && (m = path.match(/^\/jp\/auction\/([a-z]?\d{8,12})\/?$/)))
    return { site: 'ヤフオク', id: m[1], page: `https://auctions.yahoo.co.jp/jp/auction/${m[1]}` };
  if (host === 'jp.mercari.com' && (m = path.match(/^\/(?:item|transaction)\/(m\d{8,16})\/?$/)))
    return { site: 'メルカリ', id: m[1], page: `https://jp.mercari.com/item/${m[1]}` };
  if (host === 'paypayfleamarket.yahoo.co.jp' && (m = path.match(/^\/item\/([a-z]\d{6,14})\/?$/)))
    return { site: 'Yahoo!フリマ', id: m[1], page: `https://paypayfleamarket.yahoo.co.jp/item/${m[1]}` };
  if (host === 'item.fril.jp' && (m = path.match(/^\/([0-9a-f]{32})\/?$/)))
    return { site: 'ラクマ', id: m[1], page: `https://item.fril.jp/${m[1]}` };
  return null;
}

function safeImage(value: unknown, hosts: string[]): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value.replace(/&amp;/g, '&').replace(/\\u002[Ff]/g, '/'));
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (!hosts.includes(url.hostname) || !/\.(?:jpe?g|png)$/i.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}

function productNodes(html: string): any[] {
  const nodes: any[] = [];
  const visit = (node: any) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    if ([node['@type']].flat().includes('Product')) nodes.push(node);
    if (node['@graph']) visit(node['@graph']);
  };
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(match[1])); } catch { /* ほかのJSONは無視 */ }
  }
  return nodes;
}

function productImages(html: string, hosts: string[], identity?: (node: any) => boolean): string[] {
  const found: string[] = [];
  const nodes = productNodes(html).filter(node => !identity || identity(node));
  if (nodes.length !== 1) return found; // 商品が1つと決まらないときは使わない
  for (const v of [nodes[0].image].flat()) {
    const url = safeImage(typeof v === 'string' ? v : v?.url || v?.contentUrl, hosts);
    if (url && !found.includes(url)) found.push(url);
  }
  return found;
}

const YAHOO_HOSTS = ['auctions.c.yimg.jp', 'auctions.afimg.jp'];

export function listingImages(html: string, source: Source): string[] {
  const found: string[] = [];
  const add = (url: string | null) => { if (url && !found.includes(url)) found.push(url); };
  if (source.site === 'ヤフオク') {
    // 1) 商品のJSON-LDのうち、URLがこのオークションIDのものだけ（Codex指摘：ほかの商品と混ぜない）。
    const sameAuction = (node: any) => {
      try { const u = new URL(String(node.url || node['@id'] || '')); return u.protocol === 'https:' && ['auctions.yahoo.co.jp', 'page.auctions.yahoo.co.jp'].includes(u.hostname) && u.pathname.replace(/\/$/, '') === `/jp/auction/${source.id}`; }
      catch { return false; }
    };
    productImages(html, YAHOO_HOSTS, sameAuction).forEach(add);
    // 2) 無いときは写真の並び（"img":[{"image":...}]）。ページの中の並びが全部同じときだけ使う。
    if (!found.length) {
      const lists = [...html.matchAll(/"img":(\[\{"image":[\s\S]*?\}\])/g)].map(m => {
        try { return (JSON.parse(m[1]) as any[]).map(row => safeImage(row?.image, YAHOO_HOSTS)).filter((u): u is string => !!u); } catch { return null; }
      });
      if (lists.length && lists.every(l => l && l.length && l.join() === lists[0]!.join())) lists[0]!.forEach(add);
    }
  } else if (source.site === 'Yahoo!フリマ') {
    productImages(html, YAHOO_HOSTS).forEach(add);
  } else if (source.site === 'メルカリ') {
    // 写真の住所に出品IDが入っているので、ほかの商品の写真と混ざらない。
    const re = new RegExp(`https://static\\.mercdn\\.net/item/detail/(?:orig|large)/photos/${source.id}_(\\d+)\\.jpg`, 'g');
    const numbers = new Set<number>();
    for (const m of html.replace(/\\u002[Ff]|\\\//g, '/').matchAll(re)) numbers.add(Number(m[1]));
    // 1枚目しか出ていないことが多いので、1〜20を順に試す（無い番号は取り込み側で外す）。
    const max = Math.max(20, ...numbers);
    for (let n = 1; n <= Math.min(max, 20); n++) found.push(`https://static.mercdn.net/item/detail/orig/photos/${source.id}_${n}.jpg`);
  } else if (source.site === 'ラクマ') {
    const first = productImages(html, ['img.fril.jp'])[0];
    const itemNo = first?.match(/^https:\/\/img\.fril\.jp\/img\/(\d+)\//)?.[1];
    if (itemNo) {
      const re = new RegExp(`https://img\\.fril\\.jp/img/${itemNo}/l/(\\d+)\\.jpg`, 'g');
      for (const m of html.matchAll(re)) add(`https://img.fril.jp/img/${itemNo}/l/${m[1]}.jpg`);
      if (!found.length && first) add(first);
    }
  }
  return found.slice(0, 20);
}

// Geminiの判定結果。出品で付けるのは本体と電源ケーブルだけ。
export type Judgement = { body_visible: boolean; only_accessories: boolean; accessories: string[] };
export type Plan = 'keep' | 'drop';

export function parseJudgement(value: unknown): Judgement {
  const v = value as any;
  if (!v || typeof v.body_visible !== 'boolean' || typeof v.only_accessories !== 'boolean' || !Array.isArray(v.accessories)) throw Error('判定形式不正');
  const accessories = v.accessories.filter((a: unknown) => typeof a === 'string' && a.trim())
    .map((a: string) => a.trim().slice(0, 40))
    .filter((a: string) => !/電源(ケーブル|コード)/.test(a));
  return { body_visible: v.body_visible, only_accessories: v.only_accessories, accessories };
}

// 2026-12-24 ユーザー指示：写真は消さずにそのまま使う。外すのは「リモコンだけ」「B-CASカードだけ」の写真だけ。
// 本体が写っていて、リモコンなどが一緒に写っている写真はそのまま使ってよい。
const REMOTE_OR_CARD = /リモコン|B-?CAS|ＢＣＡＳ|ビーキャス|電池/i; // 「カード」だけでは外さない（Codex指摘）
export function planFor(j: Judgement): Plan {
  const noBody = !j.body_visible || j.only_accessories;
  if (noBody && j.accessories.length > 0 && j.accessories.every(a => REMOTE_OR_CARD.test(a))) return 'drop';
  return 'keep';
}
