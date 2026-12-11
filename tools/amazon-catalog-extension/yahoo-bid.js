// ヤフオクの出品ページを「#bidmax=金額」付きのURLで開いたとき、上に帯（上限・条件・「入札」ボタン）を出す。
// ボタンを押すと、入札の小窓を開いて金額の欄にその金額を入れる。
// 2026-12-07 ユーザー依頼：入札シートのO列（入札用URL）から開くと、L列の上限の金額が入った状態にする。
// 「確認する」「入札する」は絶対に押さない。入札は人が金額を見て自分で押す。
// 2026-12-09 ユーザー指示：開いてすぐ小窓を出すと写真などを確かめられないので、開いたときは商品ページのまま。
// 帯の「入札」ボタンを押したときだけ、入札の小窓を開いて金額を入れる。
(() => {
  const LABEL = '入札シートの上限';

  function parseBidMax(hash) {
    const m = /(?:^#|&)bidmax=(\d{1,8})(?:&|$)/.exec(String(hash || ''));
    if (!m) return null;
    const n = Number(m[1]);
    // ブルーレイ・モニターの上限としてありえる範囲だけ（それ以外は入れない）
    return n >= 100 && n <= 2000000 ? n : null;
  }

  // 入札シートのM列（確認条件）。「#bidmax=…&cond=…」の cond を読む（2026-12-07 ユーザー依頼「M列に記載の条件を書いて」）
  function parseCond(hash) {
    const m = /(?:^#|&)cond=([^&]*)/.exec(String(hash || ''));
    if (!m) return '';
    // 12/7 ユーザー指示：「確認条件：」の文字は出さない（古いURLに残っていても消す）
    try { return decodeURIComponent(m[1]).replace(/\s+/g, ' ').replace('確認条件：', '').trim().slice(0, 300); } catch { return ''; }
  }

  // 2026-12-09 ユーザー指示：要確認の行は、何を確かめるかを帯の2行目に端的に出す（「&check=…」）
  function parseCheck(hash) {
    const m = /(?:^#|&)check=([^&]*)/.exec(String(hash || ''));
    if (!m) return '';
    try { return decodeURIComponent(m[1]).replace(/\s+/g, ' ').trim().slice(0, 80); } catch { return ''; }
  }

  // 2026-12-10 ユーザー指示「金額の前に判断した型番を入れてください」：入札シートのC列（判断した型番）を「&model=…」で受け取る。
  // 型番に使う文字（英数字・ハイフン・スラッシュ・点・空白）だけ、40文字まで。読めなければ出さない（今までどおり金額だけ）。
  function parseModel(hash) {
    const m = /(?:^#|&)model=([^&]*)/.exec(String(hash || ''));
    if (!m) return '';
    try {
      const v = decodeURIComponent(m[1]).replace(/\s+/g, ' ').trim();
      return /^[A-Za-z0-9][A-Za-z0-9\-\/. ]{0,39}$/.test(v) ? v : '';
    } catch { return ''; }
  }

  // 小窓の「9,500円から入札できます」から、今入札できる最低額を読む
  function minBidFrom(text) {
    const m = /([\d,]+)\s*円から入札できます/.exec(String(text || ''));
    return m ? Number(m[1].replace(/,/g, '')) : null;
  }

  // 2026-12-09 ユーザー指示：開いた時点で上限オーバーなら「入札NG」を出す。
  // 今入札できる最低額＝入札があれば今の価格＋ヤフオクの入札単位、なければ今の価格（開始価格）。
  // 入札単位：〜999円 10円／〜4,999円 100円／〜9,999円 250円／〜49,999円 500円／それ以上 1,000円。
  // 12/9 実画面で確かめた：税抜1,000円・入札1件→「1,100円から」、税抜24,000円・入札2件→「24,500円から」（どちらもストア）。
  // （最初は入札単位ぶんの差を判断しない形にしていたが、q1255292451 で上限24,410円・最低24,500円が入札NGにならず、ユーザー指摘で直した）
  // price はストアなら税抜（入札の小窓の「入札額（税抜）」と同じ）。入札シートのL列もストアは税別なので同じ基準で比べる。
  function bidIncrement(price) {
    return price < 1000 ? 10 : price < 5000 ? 100 : price < 10000 ? 250 : price < 50000 ? 500 : 1000;
  }
  function nextMinBid(item) {
    if (!item || item.status !== 'open') return null;
    const price = Number(item.price), bids = Number(item.bids);
    if (!Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(bids) || bids < 0) return null;
    return bids > 0 ? price + bidIncrement(price) : price;
  }
  function surelyOver(item, max) {
    const min = nextMinBid(item);
    return min !== null && min > max;
  }
  // ページに埋め込まれた、この出品のデータ（__NEXT_DATA__ の item.detail.item）。出品IDが合うものだけ使う。
  function pageItem(doc, auctionId) {
    try {
      const data = JSON.parse(doc.getElementById('__NEXT_DATA__')?.textContent || 'null');
      const state = data?.props?.pageProps?.initialState || data?.props?.initialState;
      const item = state?.item?.detail?.item;
      return item && item.auctionId === auctionId ? item : null;
    } catch { return null; }
  }

  // 開いてよいのは入札の小窓を出すボタンだけ（今すぐ落札・購入・履歴などは対象外）
  function stockText(info) {
    return 'Amazon在庫 ' + info.stock + '/' + info.limit;
  }

  function isBidOpenButton(text) {
    const t = String(text || '').replace(/\s+/g, '');
    if (/落札|購入|履歴|評価|制限|取り消|取消/.test(t)) return false;
    return t === '入札する' || t === '値段を上げて入札' || t === '再入札する';
  }

  if (globalThis.__YAHOO_BID_TEST__) {
    globalThis.__YAHOO_BID_TEST__ = { parseBidMax, parseCond, parseCheck, parseModel, stockText, minBidFrom, isBidOpenButton, surelyOver, pageItem, bidIncrement, nextMinBid };
    return;
  }

  const max = parseBidMax(location.hash);
  if (!max) return;
  const cond = parseCond(location.hash);
  const check = cond.startsWith('【要確認】') ? parseCheck(location.hash) : '';

  const model = parseModel(location.hash);
  // 金額の前に判断した型番（12/10）。型番が無い古いURLは金額だけ。
  const yen = n => (model ? model + ' ' : '') + n.toLocaleString('ja-JP') + '円';
  let banner;
  let pressButton = false;
  // 2026-12-11 ユーザー指示：入札ボタンの左に「販売先がAmazonの在庫／在庫の上限」（例「Amazon在庫 3/5」）。
  // 商品データを読めたときだけ出す（読めない・型番が合わないときは出さない）。上限に達していれば赤い文字。
  let stockInfo = null;
  let last = null;
  function say(text, tone) {
    last = [text, tone];
    if (!banner) {
      banner = document.createElement('div');
      banner.setAttribute('data-bussan-bidmax', '');
      banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'padding:10px 16px;border-radius:8px;font:bold 15px/1.5 sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3);' +
        // 12/11 ユーザー指示「横幅は少し大きくしても大丈夫」：left:50% だと幅が画面の半分までに縮んで折り返していた。中身の幅に合わせ、画面の96%までは1行で出す。
        'width:max-content;max-width:96vw;' +
        'box-sizing:border-box;white-space:normal;overflow-wrap:anywhere;';  // 長い条件は折り返して画面からはみ出さない
      document.documentElement.appendChild(banner);
    }
    // 12/7 ユーザー指示：帯は1行（12/9：画面より長いときだけ折り返す）。背景はシートの行と同じ色（要確認＝薄い黄、×0.55＝薄いオレンジ、それ以外＝薄い赤）。
    // 先頭の文言は「入札可能 N円」＝緑の文字、「上限オーバー N円」＝赤の文字。そのあとにM列の条件を続ける。
    const hold = !!cond && cond.startsWith('【要確認】');
    const rowColor = !cond ? '#f1f3f5' : hold ? '#ffff99' : /×0\.55(?!\d)/.test(cond) ? '#f9cb9c' : '#ffcccc';
    const toneColor = { ok: '#2b8a3e', warn: '#c92a2a', info: '#495057' };
    banner.style.background = rowColor;
    banner.style.color = '#222';
    banner.style.textAlign = 'left';
    const head = document.createElement('span');
    head.setAttribute('data-bidmax-head', '');
    head.textContent = text;
    head.style.cssText = 'font-weight:bold;font-size:15px;color:' + (toneColor[tone] || toneColor.info) + ';';
    banner.replaceChildren(head);
    if (cond) {
      // 条件は先頭の文言の後ろに同じ行で続ける。【要確認】は赤字（文字として出すだけ）
      const line = document.createElement('span');
      line.style.cssText = 'font-weight:normal;font-size:14px;margin-left:10px;';
      if (hold) {
        const mark = document.createElement('span');
        mark.textContent = '【要確認】';
        mark.style.cssText = 'color:#a4161a;font-weight:bold;';
        line.append(mark);
      }
      // 12/7 ユーザー指示：倍率は ×0.55＝オレンジ・それ以外＝赤の文字（1行目と同じ太字）、金額は太字
      const rest = hold ? cond.slice('【要確認】'.length) : cond;
      let last = 0;
      for (const m of rest.matchAll(/×\d+(?:\.\d+)?|[＋－+-]?[\d,]+円/g)) {
        if (m.index > last) line.append(document.createTextNode(rest.slice(last, m.index)));
        const part = document.createElement('b');
        part.textContent = m[0];
        if (m[0].startsWith('×')) {
          part.style.cssText = 'font-size:15px;color:' + (/^×0\.55$/.test(m[0]) ? '#d9480f' : '#c92a2a') + ';';
        }
        line.append(part);
        last = m.index + m[0].length;
      }
      if (last < rest.length) line.append(document.createTextNode(rest.slice(last)));
      banner.append(line);
    }
    if (stockInfo) {
      const stock = document.createElement('span');
      stock.setAttribute('data-bidmax-stock', '');
      stock.textContent = stockText(stockInfo);
      stock.style.cssText = 'margin-left:12px;font-weight:bold;font-size:14px;white-space:nowrap;color:' +
        (stockInfo.stock >= stockInfo.limit ? '#c92a2a' : '#222') + ';';
      banner.append(stock);
    }
    if (pressButton) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-bidmax-fill', '');
      button.textContent = '入札';  // 12/9 ユーザー指示：文言は「入札」（ヤフオクの「入札する」とは別。押しても小窓に金額を入れるだけ）
      button.style.cssText = 'margin-left:12px;padding:4px 12px;border:0;border-radius:6px;background:#2b8a3e;color:#fff;' +
        'font:bold 14px/1.5 sans-serif;cursor:pointer;';
      button.addEventListener('click', () => { if (!busy) run(); });
      banner.append(button);
    }
    if (check) {
      // 要確認のときだけ2行目：何を確かめるか（文字として出すだけ）
      const second = document.createElement('div');
      second.setAttribute('data-bidmax-check', '');
      second.style.cssText = 'margin-top:4px;font-weight:bold;font-size:14px;color:#a4161a;';
      second.textContent = '確認：' + check;
      banner.append(second);
    }
  }

  const visible = el => !!el && el.offsetParent !== null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function findDialogInput() {
    const input = document.getElementById('inputPrice');
    if (!visible(input)) return null;
    const dialog = input.closest('[role=dialog],dialog,[aria-modal=true]');
    return dialog ? { input, dialog } : null;
  }

  // 何かの小窓がもう開いているか（開いているのに金額の欄が見つからないときは、別のボタンを押さない）
  // 入れ物が dialog でない作りでも、入札の小窓の文言（「◯円から入札できます」）が画面に出ていれば開いているとみなす
  const dialogOpen = () => [...document.querySelectorAll('[role=dialog],dialog[open],[aria-modal=true]')].some(visible)
    || /[\d,]+\s*円から入札できます/.test(document.body?.innerText || '');

  function setPrice(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus();
    setter.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  let busy = false;
  async function run() {
    if (stockFull()) return stockNg();
    busy = true; pressButton = false;
    try { await fill(); } finally { busy = false; }
  }
  // 失敗や上限オーバーのあとも、帯のボタンでもう一度やり直せるようにする
  // 12/11 ユーザー指示：Amazonの在庫が上限と同じ（以上）なら、落札すると上限を超えるので入札NG。ボタンは出さない。
  function stockFull() { return !!stockInfo && stockInfo.stock >= stockInfo.limit; }
  function stockNg() { pressButton = false; say(`入札NG 在庫上限 ${yen(max)}`, 'warn'); }
  function again(text, tone) { if (stockFull()) return stockNg(); pressButton = true; say(text, tone); }
  // 12/9 ユーザー指示：上限オーバーのときに「入札」ボタンを出すと間違えて入札するおそれがあるので、ボタンは出さない。
  function over() { pressButton = false; say(`入札NG 上限オーバー ${yen(max)}`, 'warn'); }

  async function fill() {
    say(`${LABEL} ${yen(max)}：入札の画面を開いています…`, 'info');
    // 小窓を開くボタンは1回だけ押す（押し直すと小窓を閉じたり状態を変えたりするおそれがあるため）
    let found = findDialogInput();
    // 小窓がすでに開いているときは、出来上がるのを少し待つだけで、ページのボタンは押さない
    for (let i = 0; i < 6 && !found && dialogOpen(); i++) { await sleep(500); found = findDialogInput(); }
    if (!found && dialogOpen()) {
      again(`${LABEL} ${yen(max)}：開いている画面に入札額の欄が見つかりません。その画面を閉じてからもう一度押すか、金額を手で入れてください。`, 'warn');
      return;
    }
    let clicked = false;
    for (let i = 0; i < 40 && !found; i++) {
      if (!clicked) {
        const button = [...document.querySelectorAll('button')].find(b => visible(b) && isBidOpenButton(b.innerText));
        if (button) { button.click(); clicked = true; }
      }
      await sleep(500);
      found = findDialogInput();
    }
    if (!found) {
      again(`${LABEL} ${yen(max)}：入札の画面を開けませんでした（終了・ログイン切れなど）。金額は手で入れてください。`, 'warn');
      return;
    }
    const min = minBidFrom(found.dialog.innerText);
    if (!min) {
      again(`${LABEL} ${yen(max)}：今入札できる最低額を読めなかったので、金額は入れていません。手で確かめて入れてください。`, 'warn');
      return;
    }
    if (min > max) {
      over();  // 12/7 ユーザー指示：上がっているときは「上限オーバー 入札の金額」。12/9：先頭に「入札NG」
      return;
    }
    if (stockFull()) return stockNg();  // 12/11（Codex指摘）：在庫上限が後から分かったら金額を入れない
    setPrice(found.input, max);
    await sleep(300);
    if (found.input.value !== String(max)) {
      again(`${LABEL} ${yen(max)}：金額を入れられませんでした。手で入れてください。`, 'warn');
      return;
    }
    again(`入札可能 ${yen(max)}`, 'ok');  // 12/7 ユーザー指示：入札できるときは「入札可能 金額」（小窓を閉じたらボタンで入れ直せる）
  }

  // 開いたときは小窓を開かず、上限と条件とボタンだけを出す。
  // 12/9：ページのデータで確実に上限オーバーなら、開いた時点で先頭に「入札NG」。読めないときは今までどおり。
  function first() {
    if (surelyOver(pageItem(document, location.pathname.split('/').pop()), max)) over();
    else again(`${LABEL} ${yen(max)}`, 'info');
  }
  if (model) {
    // 12/11（Codex指摘）：在庫を確かめる前にボタンを出すと、在庫が上限でも押せてしまう。
    // ボタンは在庫が届いてから出す。5秒たっても届かない・見つからないときは今までどおり出す（型番の無い行・取得失敗で入札できなくならないように）。
    say(`${LABEL} ${yen(max)}：在庫を確かめています…`, 'info');
    let ready = false;
    const go = () => { if (!ready) { ready = true; first(); } };
    setTimeout(go, 5000);
    chrome.runtime.sendMessage({ type: 'bid-stock', model }).then(res => {
      if (res?.ok && res.data) stockInfo = res.data;
      if (!ready) return go();
      if (stockFull()) stockNg();
      else if (last) say(last[0], last[1]);
    }).catch(go);
  } else first();
})();
