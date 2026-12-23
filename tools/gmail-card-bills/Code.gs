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
  for (const thread of GmailApp.search(QUERY, 0, 100)) {
    for (const message of thread.getMessages()) {
      const id = message.getId();
      if (sent.includes(id) || !SENDER.test(message.getFrom())) continue;
      const response = UrlFetchApp.fetch(ENDPOINT, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-card-bill-token': TOKEN },
        payload: JSON.stringify({
          sourceId: 'gmail:' + id, account: ACCOUNT, from: message.getFrom(), subject: message.getSubject(),
          body: message.getPlainBody().slice(0, 15000), receivedAt: message.getDate().toISOString(),
        }),
      });
      const code = response.getResponseCode();
      if (code === 401) throw new Error('合言葉が違います。TOKEN を確かめてください。');
      // 読めなかったメール（広告など）も 200 で返るので、二度送らないように覚える
      if (code === 200) sent.push(id);
      else console.warn('送れませんでした', code, response.getContentText().slice(0, 200));
    }
  }
  props.setProperty('sentIds', JSON.stringify(sent.slice(-1000)));
}
