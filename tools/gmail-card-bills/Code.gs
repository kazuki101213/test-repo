// 2026-12-23 カード会社の請求メール（セゾン・PayPayカード・アメックス）を管理アプリへ送る。
// 請求メールが届く2つのGmail（kooo… と kazuki10.12.13）それぞれで、Google Apps Script のプロジェクトに貼り付けて使う。
// 使い方：
//   1. 下の TOKEN に合言葉を入れる（合言葉は管理アプリ側の vault の card_bill_ingest_token。ノートには書かない）。
//   2. setup を1回だけ実行し、Googleの許可の画面で許可する。以後1時間ごとに sendCardBills が動く。
// 送ったメールのidは Script Properties に覚え、同じメールは二度送らない（アプリ側でも1通1回）。
// メールを読むだけで、Gmailのメールを消したり送ったりはしない。
const ENDPOINT = 'https://xgoppuqoqeppckyunnvx.supabase.co/functions/v1/card-bill-mail';
const TOKEN = 'ここに合言葉';
const ACCOUNT = '';  // 例：'kooo' / 'kazuki'。空でもよい
const QUERY = '{from:saisoncard.co.jp from:paypay-card.co.jp from:americanexpress.com} newer_than:30d';
const SENDER = /@([a-z0-9-]+\.)*(saisoncard\.co\.jp|paypay-card\.co\.jp|americanexpress\.com)>?\s*$/i;

function setup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sendCardBills').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendCardBills').timeBased().everyHours(1).create();
  sendCardBills();
}

function sendCardBills() {
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('sentIds') || '[]');
  const startedAt = Date.now();
  // 100件ずつ、最大500件まで順に見る（2026-12-23 Codexの指摘：100件より後ろのメールを取りこぼさない）。5分で打ち切り、残りは次の回。
  for (let start = 0; start < 500 && Date.now() - startedAt < 5 * 60 * 1000; start += 100) {
    const threads = GmailApp.search(QUERY, start, 100);
    for (const thread of threads) {
      for (const message of thread.getMessages()) {
        const id = message.getId();
        if (sent.includes(id) || !SENDER.test(message.getFrom())) continue;
        const response = UrlFetchApp.fetch(ENDPOINT, {
          method: 'post', contentType: 'application/json', muteHttpExceptions: true,
          headers: { 'x-card-bill-token': TOKEN },
          payload: JSON.stringify({
            sourceId: 'gmail:' + id, account: ACCOUNT, from: message.getFrom(), subject: message.getSubject(),
            // Gmail が付けた送り主の確かめの結果。アプリ側で DMARC が pass か見る
            auth: String(message.getHeader('Authentication-Results') || '').slice(0, 4000),
            body: message.getPlainBody().slice(0, 15000), receivedAt: message.getDate().toISOString(),
          }),
        });
        const code = response.getResponseCode();
        if (code === 401) { props.setProperty('sentIds', JSON.stringify(sent.slice(-1000))); throw new Error('合言葉が違います。TOKEN を確かめてください。'); }
        // 読めなかったメール（広告など）も 200 で返るので、二度送らないように覚える。
        // 返事が届かなかったときは覚えないので次の回にもう一度送るが、アプリ側が同じメールを二度記録しない。
        if (code === 200) {
          sent.push(id);
          if (response.getContentText().indexOf('"authenticated":false') >= 0) console.warn('送り主を確かめられなかったので記録しませんでした', message.getFrom(), message.getSubject());
        } else console.warn('送れませんでした', code, response.getContentText().slice(0, 200));
      }
    }
    if (threads.length < 100) break;
  }
  props.setProperty('sentIds', JSON.stringify(sent.slice(-1000)));
}
