// 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」「作って」：
// 買ったあとの取引画面には支払い方法が出ないので、購入手続きの画面（購入を確定する前）に出ている支払い方法を読み、
// 商品IDごとに管理アプリへ控える（在庫登録の画面でそのカードが最初から入る）。
// 読むだけ。ボタンは押さない・何も入力しない。カードは下4桁だけを送る（番号の残り・有効期限・名義は送らない）。
// 対象：メルカリ（/purchase/m…）、Yahoo!フリマ（/item/…/order）、ヤフオク（ストアの注文確認 /order/review、取引ナビの購入手続き /buyer/payment/input）。
// ラクマは購入手続きの画面を確かめられていない（楽天のログインが要る）ので対象外。
// 2026-12-27 ユーザー指示「なるだけハイフンをなくす」：買ったあとの画面に支払い方法が出るものは、そこからも読む。
// ・ヤフオク（ストア）の取引ナビ /order/status の「お支払い情報」、Yahoo!ショッピングの注文詳細の「お支払い方法」。
//   スマホのアプリで買った分も、巡回や自分でこの画面を開いたときに控えられる。
// ・ヤフオクのまとめて取引は代表の商品でまとめて払うので、代表の支払い画面で、同じ組の商品にも同じ支払い方法を控える。
// メルカリ・Yahoo!フリマ・ヤフオク（個人）の取引画面には支払い方法が出ない（Yahoo!かんたん決済の支払い明細は再ログインが要る）。
(() => {
  const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const cardLast4 = text => {
    const m = norm(text).match(/(?:[*＊•●・xX]{2,}[\s*＊•●・xX-]*|下4桁\s*|末尾\s*)([0-9]{4})(?![0-9])/);
    return m ? m[1] : null;
  };
  const BALANCE = /残高|ポイント/;
  function fromLabel(label) {
    const raw = norm(label);
    if (!raw) return null;
    const last4 = cardLast4(raw);
    if (last4) return { method: 'card', last4, label: 'クレジットカード 下4桁' + last4 };
    // カード番号・有効期限などが混ざっても送らないよう、カード以外の名前からは数字と記号を全部消す（Codex指摘）
    if (/クレジットカード|カード決済/.test(raw)) return null; // カードなのに下4桁が読めない
    const l = raw.replace(/[0-9０-９*＊•●xX\/／:-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!l) return null;
    return { method: BALANCE.test(l) ? 'balance' : 'other', last4: null, label: l };
  }
  // クーポンも選択肢（ラジオボタン）なので、「【PayPay決済限定】ゴールドクーポン…」を支払い方法と取り違えない
  const COUPON = /クーポン|円\s*(?:OFF|オフ|引)|割引/i;
  // 買ったあとの画面の「支払い方法」の欄（例：「PayPayクレジット VISA **** **** **** 7630」）。1つに決まらなければ null
  function parsePaidMethod(text) {
    const raw = norm(text).replace(/注文履歴とPayPayアプリの表示が異なる場合.*$/, '');
    if (!raw) return null;
    const cards = new Set([...raw.matchAll(/(?:[*＊•●・xX]{2,}[\s*＊•●・xX-]*|下4桁\s*|末尾\s*)([0-9]{4})(?![0-9])/g)].map(m => m[1]));
    const credit = /PayPay(?:クレジット|あと払い)/.test(raw);
    const balance = /PayPay\s*[（(]?残高/.test(raw);
    if (cards.size > 1 || (balance && (credit || cards.size))) return null;
    // PayPayクレジットに出る下4桁は、もとのPayPayカードのもの。名前の方で控える（購入手続きの画面と同じ）
    if (credit) return { method: 'other', last4: null, label: 'PayPayクレジット' };
    if (balance) return { method: 'balance', last4: null, label: 'PayPay残高' };
    if (cards.size) { const [last4] = cards; return { method: 'card', last4, label: 'クレジットカード 下4桁' + last4 }; }
    return null;
  }
  // fields: 画面の見出しと中身の組 [[見出し, 中身], …]（たたまれた欄も含む）
  function parsePaidFields(fields) {
    const found = (fields || []).filter(([name]) => /^(お)?支払い?方法$/.test(norm(name)));
    return found.length === 1 ? parsePaidMethod(found[0][1]) : null;
  }
  function shoppingOrderId(fields) {
    const found = (fields || []).filter(([name]) => norm(name) === '注文番号').map(([, value]) => norm(value).toLowerCase());
    return found.length === 1 && /^[a-z0-9][a-z0-9_-]{0,48}-[0-9]{4,15}$/.test(found[0]) ? found[0] : null;
  }
  // まとめて取引の商品一覧（/trade/bundle のページのデータ）から、代表以外の商品ID。代表が入っていなければ使わない
  function bundleMembers(state, aid) {
    const items = state?.props?.pageProps?.initialState?.bundle?.bundle?.items;
    const ids = Array.isArray(items) ? items.map(item => String(item?.auctionId ?? '')) : [];
    if (!ids.includes(aid) || ids.length > 30 || ids.some(id => !/^(?:[a-z][0-9]{6,12}|[0-9]{10})$/i.test(id))) return [];
    return [...new Set(ids)].filter(id => id !== aid);
  }
  // lines: 画面の文字の行、radios: [{name, checked, label}]
  function parsePurchasePayment(site, lines, radios = []) {
    lines = (lines || []).map(norm).filter(Boolean);
    if (site === 'flea' || site === 'contact') {
      const checked = radios.filter(r => r.checked && !COUPON.test(r.label));
      // Yahoo!フリマは「支払い方法」（name=method）と「カード」（name=creditcard）が別。カード以外を選んでいたら、隠れたカードの選択は見ない
      const chosen = checked.find(r => r.name === 'method');
      if (chosen && !/クレジットカード/.test(chosen.label)) return fromLabel(chosen.label);
      const card = checked.map(r => cardLast4(r.label)).find(Boolean);
      if (card) return { method: 'card', last4: card, label: 'クレジットカード 下4桁' + card };
      const method = checked.find(r => r.name === 'method' || /支払|払い|PayPay|残高|クレジット/.test(r.label));
      if (method && !/クレジットカード/.test(method.label)) return fromLabel(method.label);
      return null; // クレジットカードを選んだのにカードが分からない・何も選ばれていない
    }
    // メルカリ・ヤフオク（ストア）：「支払い方法」「お支払い方法」の見出しから次の見出しまで
    const start = lines.findIndex(l => /^(お)?支払い?方法$/.test(l));
    if (start < 0) return null;
    const stop = /^(配送先|お届け先|配送方法|お届け方法|購入内容|商品代金|クーポン|ポイント利用)/;
    const section = [];
    for (const l of lines.slice(start + 1, start + 14)) { if (stop.test(l)) break; section.push(l); }
    const last4 = section.map(cardLast4).find(Boolean);
    if (last4) return { method: 'card', last4, label: 'クレジットカード 下4桁' + last4 };
    const label = section.find(l => !/^(変更する|変更|選択してください|支払い方法について)$/.test(l) && !/規約|について$|なら|お得|キャンペーン/.test(l) && !COUPON.test(l));
    if (!label || /未設定|選択してください/.test(label)) return null;
    return fromLabel(label);
  }
  function pageTarget(loc) {
    const path = loc.pathname.replace(/\/$/, '');
    if (loc.origin === 'https://jp.mercari.com') {
      const m = path.match(/^\/purchase\/(m[0-9]{6,20})$/);
      return m ? { site: 'mercari', marketplace: 'メルカリ', itemId: m[1] } : null;
    }
    if (loc.origin === 'https://paypayfleamarket-sec.yahoo.co.jp') {
      const m = path.match(/^\/item\/([a-z][0-9]{6,20})\/order$/);
      return m ? { site: 'flea', marketplace: 'ヤフフリ', itemId: m[1] } : null;
    }
    const params = new URLSearchParams(loc.search);
    if (loc.origin === 'https://buy.auctions.yahoo.co.jp' && path === '/order/review') {
      const aid = params.get('auctionId') || '';
      return /^[a-z]?[0-9]{6,12}$/i.test(aid) ? { site: 'store', marketplace: 'ヤフオク', itemId: aid } : null;
    }
    if (loc.origin === 'https://contact.auctions.yahoo.co.jp' && path === '/buyer/payment/input') {
      const aid = params.get('aid') || '';
      return /^[a-z]?[0-9]{6,12}$/i.test(aid) ? { site: 'contact', marketplace: 'ヤフオク', itemId: aid } : null;
    }
    if (loc.origin === 'https://buy.auctions.yahoo.co.jp' && path === '/order/status') {
      const aid = params.get('auctionId') || '';
      return /^[a-z]?[0-9]{6,12}$/i.test(aid) ? { site: 'paid-store', marketplace: 'ヤフオク', itemId: aid } : null;
    }
    // 注文番号はURLに無いので、画面の「注文番号」から読む
    if (loc.origin === 'https://odhistory.shopping.yahoo.co.jp' && path === '/order-history/details') return { site: 'paid-shopping', marketplace: 'Yahoo！ショッピング', itemId: null };
    return null;
  }
  if (typeof window === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime?.id) {
    globalThis.bussanPurchasePayment = { parsePurchasePayment, pageTarget, cardLast4, parsePaidMethod, parsePaidFields, shoppingOrderId, bundleMembers };
    return;
  }
  // 同じ画面で2回動かない（ページ内で画面が切り替わる場合も見張りは1つ）
  if (document.documentElement.hasAttribute('data-bussan-payment')) return;
  document.documentElement.setAttribute('data-bussan-payment', '1');
  // メルカリは商品ページから購入手続きへ読み込み直さずに移るので、どのページでも見張り、購入手続きの画面のときだけ読む。
  let lastSent = '';
  function radioList() {
    // 画面に出ていない選択肢（閉じた枠の中など）は見ない（Codex指摘）
    return [...document.querySelectorAll('input[type=radio]')].map(r => {
      const box = r.closest('label') || r.parentElement;
      return { name: r.name || '', checked: r.checked, label: norm(box?.innerText || r.getAttribute('aria-label') || ''), shown: Boolean(box && box.getClientRects().length && (typeof box.checkVisibility !== 'function' || box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) };
    }).filter(r => r.shown);
  }
  // 見出し（dt）と、そのすぐ後の中身（dd）。中に入れ子の dl があっても、外側の dt だけを組にする。
  function paidFields() {
    return [...document.querySelectorAll('dl > dt')].filter(dt => dt.nextElementSibling?.tagName === 'DD')
      .map(dt => [dt.textContent, spaced(dt.nextElementSibling)]);
  }
  // <br> や隣の欄との間が詰まって「VISA7630」のようにつながらないよう、文字のかたまりごとに空ける
  function spaced(element) {
    const parts = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) parts.push(walker.currentNode.textContent);
    return parts.join(' ');
  }
  // 代表の商品と一緒に払うまとめて取引の商品ID。同じ取引ナビの画面を裏で読むだけ（ボタンは押さない）。読めなければ何もしない。
  const bundles = new Map();
  const readBundle = aid => {
    if (!bundles.has(aid)) bundles.set(aid, findBundle(aid).catch(() => { bundles.delete(aid); return []; }));
    return bundles.get(aid);
  };
  async function pageData(url) {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok || new URL(response.url).origin !== location.origin) throw new Error('まとめて取引を読めません');
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  }
  async function findBundle(aid) {
    const top = await pageData('/trade/top?aid=' + encodeURIComponent(aid));
    const links = [...top.querySelectorAll('a[href]')].filter(a => norm(a.textContent) === 'まとめて取引する商品を見る').map(a => new URL(a.getAttribute('href'), location.origin));
    if (links.length !== 1 || links[0].origin !== location.origin || links[0].pathname !== '/trade/bundle' || links[0].searchParams.get('aid') !== aid) return [];
    const list = await pageData(links[0].href);
    return bundleMembers(JSON.parse(list.getElementById('__NEXT_DATA__')?.textContent || 'null'), aid);
  }
  async function sendBundle(target, found, key) {
    for (const itemId of await readBundle(target.itemId)) {
      if (key !== lastSent) return; // 読んでいる間に支払い方法を選び直した
      await chrome.runtime.sendMessage({ type: 'purchase-payment', marketplace: target.marketplace, itemId, bundleOf: target.itemId, method: found.method, last4: found.last4, label: found.label }).catch(() => {});
    }
  }
  // 2026-12-29 ユーザー指示「まとめて取引の商品は、追跡番号を待たず、登録した時に同梱と入るように」：
  // 支払い方法が読めなくても、どの商品が同じ組かを管理アプリへ控える（在庫登録の時に「…同梱。」のコメントになる）。
  const groups = new Map(); // 商品ID → 読んだ回数。読めなかった時は3回まで読み直す
  let groupBusy = false;
  async function sendGroup(target) {
    const tries = groups.get(target.itemId) || 0;
    if (groupBusy || tries >= 3) return;
    groupBusy = true;
    groups.set(target.itemId, tries + 1);
    try {
      const members = await readBundle(target.itemId);
      if (!bundles.has(target.itemId)) return; // 読めなかった
      if (members.length) await chrome.runtime.sendMessage({ type: 'purchase-bundle', marketplace: target.marketplace, itemId: target.itemId, members });
      groups.set(target.itemId, 3);
    } catch { /* 次の見回りで送り直す */ } finally { groupBusy = false; }
  }
  function check() {
    const target = pageTarget(location);
    if (!target) return;
    if (target.site === 'contact') void sendGroup(target);
    let found;
    if (target.site.startsWith('paid-')) {
      const fields = paidFields();
      if (target.site === 'paid-shopping') target.itemId = shoppingOrderId(fields);
      found = target.itemId ? parsePaidFields(fields) : null;
    } else found = parsePurchasePayment(target.site, (document.body?.innerText || '').split('\n'), radioList());
    if (!found) return;
    const key = [target.marketplace, target.itemId, found.method, found.last4 || '', found.label].join('|');
    if (key === lastSent) return;
    lastSent = key;
    chrome.runtime.sendMessage({ type: 'purchase-payment', marketplace: target.marketplace, itemId: target.itemId, method: found.method, last4: found.last4, label: found.label })
      .catch(() => { lastSent = ''; });
    if (target.site === 'contact') void sendBundle(target, found, key);
  }
  let pending = null;
  const observer = new MutationObserver(() => { if (!pending && pageTarget(location)) pending = setTimeout(() => { pending = null; check(); }, 800); });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['checked', 'aria-checked', 'class'] });
  document.addEventListener('change', () => setTimeout(check, 300), true);
  setInterval(check, 5000);
  check();
})();
