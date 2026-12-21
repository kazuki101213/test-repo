// 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」「作って」：
// 買ったあとの取引画面には支払い方法が出ないので、購入手続きの画面（購入を確定する前）に出ている支払い方法を読み、
// 商品IDごとに管理アプリへ控える（在庫登録の画面でそのカードが最初から入る）。
// 読むだけ。ボタンは押さない・何も入力しない。カードは下4桁だけを送る（番号の残り・有効期限・名義は送らない）。
// 対象：メルカリ（/purchase/m…）、Yahoo!フリマ（/item/…/order）、ヤフオク（ストアの注文確認 /order/review、取引ナビの購入手続き /buyer/payment/input）。
// ラクマは購入手続きの画面を確かめられていない（楽天のログインが要る）ので対象外。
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
  // lines: 画面の文字の行、radios: [{name, checked, label}]
  function parsePurchasePayment(site, lines, radios = []) {
    lines = (lines || []).map(norm).filter(Boolean);
    if (site === 'flea' || site === 'contact') {
      const checked = radios.filter(r => r.checked);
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
    const label = section.find(l => !/^(変更する|変更|選択してください|支払い方法について)$/.test(l) && !/規約|について$|なら|お得|キャンペーン/.test(l));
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
    return null;
  }
  if (typeof window === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime?.id) {
    globalThis.bussanPurchasePayment = { parsePurchasePayment, pageTarget, cardLast4 };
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
  function check() {
    const target = pageTarget(location);
    if (!target) return;
    const found = parsePurchasePayment(target.site, (document.body?.innerText || '').split('\n'), radioList());
    if (!found) return;
    const key = [target.marketplace, target.itemId, found.method, found.last4 || '', found.label].join('|');
    if (key === lastSent) return;
    lastSent = key;
    chrome.runtime.sendMessage({ type: 'purchase-payment', marketplace: target.marketplace, itemId: target.itemId, method: found.method, last4: found.last4, label: found.label })
      .catch(() => { lastSent = ''; });
  }
  let pending = null;
  const observer = new MutationObserver(() => { if (!pending && pageTarget(location)) pending = setTimeout(() => { pending = null; check(); }, 800); });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['checked', 'aria-checked', 'class'] });
  document.addEventListener('change', () => setTimeout(check, 300), true);
  setInterval(check, 5000);
  check();
})();
