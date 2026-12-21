// 2026-12-21 管理アプリの在庫の価格欄の「Amazon」ボタンは、URLの最後に #bussan-price を付けて開く。
// Amazonはページを開いた直後にURLを書き換えて（例：?th=1）この目印を消すので、ページの処理より先（document_start）に読み取り、
// このタブの記憶（sessionStorage）にASINごとに残す。価格変更のカードを出すかは content.js がこの記憶で決める。
(() => {
  if (location.hash !== '#bussan-price') return;
  const asin = location.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?=\/|$)/i)?.[1].toUpperCase();
  if (!asin) return;
  try {
    sessionStorage.setItem('bussan-price-card:' + asin, '1');
  } catch { /* 記憶できないときは content.js が目印を直接見る */ }
})();
