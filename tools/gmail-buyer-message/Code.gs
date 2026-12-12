// 2026-12-13 Amazonの購入者メッセージ（「Amazonのカスタマー ○○ 様からのお問い合わせ」メール）を管理アプリへ送る。
// Amazonの通知メールが届くGmailのアカウントで、Google Apps Script のプロジェクトに貼り付けて使う。
// 使い方：
//   1. 下の TOKEN に合言葉を入れる（合言葉は管理アプリ側の vault の buyer_message_ingest_token。ノートには書かない）。
//   2. setup を1回だけ実行し、Googleの許可の画面で許可する。以後5分ごとに sendBuyerMessages が動く。
// 送ったメールのidは Script Properties に覚え、同じメールは二度送らない（アプリ側でも1通1回）。
// 同じ購入者の2通目以降は同じスレッドに入るので、スレッドではなくメール1通ずつで見る。
const ENDPOINT = 'https://xgoppuqoqeppckyunnvx.supabase.co/functions/v1/amazon-buyer-message';
const TOKEN = 'ここに合言葉';
const ACCOUNT = '';  // 例：'Amazon1'。空でもよい
const QUERY = 'from:marketplace.amazon.co.jp subject:(様からのお問い合わせ) newer_than:3d';

function setup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sendBuyerMessages').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendBuyerMessages').timeBased().everyMinutes(5).create();
  sendBuyerMessages();
}

function sendBuyerMessages() {
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('sentIds') || '[]');
  const since = Date.now() - 4 * 24 * 3600 * 1000;
  for (const thread of GmailApp.search(QUERY, 0, 50)) {
    for (const message of thread.getMessages()) {
      const id = message.getId();
      if (sent.includes(id) || message.getDate().getTime() < since) continue;
      if (!/marketplace\.amazon\.co\.jp/i.test(message.getFrom()) || !/様からのお問い合わせ/.test(message.getSubject())) continue;
      const response = UrlFetchApp.fetch(ENDPOINT, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-buyer-message-token': TOKEN },
        payload: JSON.stringify({
          sourceId: 'gmail:' + id, account: ACCOUNT, subject: message.getSubject(),
          body: message.getPlainBody().slice(0, 50000), receivedAt: message.getDate().toISOString(),
        }),
      });
      const code = response.getResponseCode();
      if (code === 401) throw new Error('合言葉が違います。TOKEN を確かめてください。');
      if (code === 200) sent.push(id);
      else console.warn('送れませんでした', code, response.getContentText().slice(0, 200));
    }
  }
  props.setProperty('sentIds', JSON.stringify(sent.slice(-300)));
}
