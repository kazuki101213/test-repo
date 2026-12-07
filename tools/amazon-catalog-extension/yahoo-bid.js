// ヤフオクの出品ページを「#bidmax=金額」付きのURLで開いたとき、入札の小窓を開いて金額の欄にその金額を入れる。
// 2026-12-07 ユーザー依頼：入札シートのO列（入札用URL）から開くと、L列の上限の金額が入った状態にする。
// 「確認する」「入札する」は絶対に押さない。入札は人が金額を見て自分で押す。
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

  // 小窓の「9,500円から入札できます」から、今入札できる最低額を読む
  function minBidFrom(text) {
    const m = /([\d,]+)\s*円から入札できます/.exec(String(text || ''));
    return m ? Number(m[1].replace(/,/g, '')) : null;
  }

  // 開いてよいのは入札の小窓を出すボタンだけ（今すぐ落札・購入・履歴などは対象外）
  function isBidOpenButton(text) {
    const t = String(text || '').replace(/\s+/g, '');
    if (/落札|購入|履歴|評価|制限|取り消|取消/.test(t)) return false;
    return t === '入札する' || t === '値段を上げて入札' || t === '再入札する';
  }

  if (globalThis.__YAHOO_BID_TEST__) {
    globalThis.__YAHOO_BID_TEST__ = { parseBidMax, parseCond, minBidFrom, isBidOpenButton };
    return;
  }

  const max = parseBidMax(location.hash);
  if (!max) return;
  const cond = parseCond(location.hash);

  const yen = n => n.toLocaleString('ja-JP') + '円';
  let banner;
  function say(text, tone) {
    if (!banner) {
      banner = document.createElement('div');
      banner.setAttribute('data-bussan-bidmax', '');
      banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'padding:10px 16px;border-radius:8px;font:bold 15px/1.5 sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3);max-width:90vw;';
      document.documentElement.appendChild(banner);
    }
    // 12/7 ユーザー指示：帯は1行。背景はシートの行と同じ色（要確認＝薄い黄、×0.55＝薄いオレンジ、それ以外＝薄い赤）。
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
  }

  const visible = el => !!el && el.offsetParent !== null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function findDialogInput() {
    const input = document.getElementById('inputPrice');
    if (!visible(input)) return null;
    const dialog = input.closest('[role=dialog],dialog,[aria-modal=true]');
    return dialog ? { input, dialog } : null;
  }

  function setPrice(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    input.focus();
    setter.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function run() {
    say(`${LABEL} ${yen(max)}：入札の画面を開いています…`, 'info');
    // 小窓を開くボタンは1回だけ押す（押し直すと小窓を閉じたり状態を変えたりするおそれがあるため）
    let found = findDialogInput();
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
      say(`${LABEL} ${yen(max)}：入札の画面を開けませんでした（終了・ログイン切れなど）。金額は手で入れてください。`, 'warn');
      return;
    }
    const min = minBidFrom(found.dialog.innerText);
    if (!min) {
      say(`${LABEL} ${yen(max)}：今入札できる最低額を読めなかったので、金額は入れていません。手で確かめて入れてください。`, 'warn');
      return;
    }
    if (min > max) {
      say(`上限オーバー ${yen(max)}`, 'warn');  // 12/7 ユーザー指示：上がっているときは「上限オーバー 入札の金額」
      return;
    }
    setPrice(found.input, max);
    await sleep(300);
    if (found.input.value !== String(max)) {
      say(`${LABEL} ${yen(max)}：金額を入れられませんでした。手で入れてください。`, 'warn');
      return;
    }
    say(`入札可能 ${yen(max)}`, 'ok');  // 12/7 ユーザー指示：入札できるときは「入札可能 金額」
  }

  run();
})();
