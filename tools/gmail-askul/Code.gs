// 2026-12-29 アスクルの注文・発送のメールを管理アプリへ送り、経費に入れる（アスクルのサイトへのログインは要らない）。
// アスクルのメールが届くGmail（kooo…）で、すでに動いている Apps Script「カード請求メールの取り込み」に、
// 新しいファイルとして貼り付けて使う（合言葉 TOKEN は、そのプロジェクトの Code.gs のものをそのまま使う）。
// 使い方：貼り付けて保存し、setupAskulMail を1回だけ実行する。以後1時間ごとに sendAskulMails が動く。
// メールを読むだけで、Gmailのメールを消したり送ったりはしない。
const ASKUL_ENDPOINT = 'https://xgoppuqoqeppckyunnvx.supabase.co/functions/v1/askul-mail';
const ASKUL_SENDER = /@([a-z0-9-]+\.)*askul\.co\.jp>?\s*$/i;
// 広告や配達のお知らせは送らない
const ASKUL_SUBJECT = /ご注文|商品発送のお知らせ|取消|取り消し|取りやめ|キャンセル|返品|返金|欠品|在庫切れ/;

function setupAskulMail() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sendAskulMails').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sendAskulMails').timeBased().everyHours(1).create();
  sendAskulMails();
}

function postAskulMail(payload) {
  const response = UrlFetchApp.fetch(ASKUL_ENDPOINT, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-askul-mail-token': TOKEN }, payload: JSON.stringify(payload),
  });
  if (response.getResponseCode() === 401) throw new Error('合言葉が違います。TOKEN を確かめてください。');
  return response;
}

function sendAskulMails() {
  const props = PropertiesService.getScriptProperties();
  const sent = JSON.parse(props.getProperty('askulSentIds') || '[]');
  const startedAt = Date.now();
  // 前回すべて見終わった日時（の1日前）より後のメールだけを探す。最初は30日分。送れなかったメールがある回は、見終わったことにしない。
  const since = Number(props.getProperty('askulDoneUntil') || 0);
  const query = 'from:askul.co.jp' + (since ? ' after:' + Math.floor(since / 1000 - 86400) : ' newer_than:30d');
  let finished = false;
  let failed = 0;
  try {
    for (let start = 0; Date.now() - startedAt < 5 * 60 * 1000; start += 100) {
      const threads = GmailApp.search(query, start, 100);
      for (const thread of threads) {
        for (const message of thread.getMessages()) {
          const id = message.getId();
          if (sent.includes(id) || !ASKUL_SENDER.test(message.getFrom()) || !ASKUL_SUBJECT.test(message.getSubject())) continue;
          const response = postAskulMail({
            sourceId: 'gmail:' + id, subject: message.getSubject(), receivedAt: message.getDate().toISOString(),
            // Gmail が付けた送り主の確かめの結果。アプリ側で DMARC が pass か見る
            auth: String(message.getHeader('Authentication-Results') || '').slice(0, 4000),
            // 注文メールはHTMLだけ、発送メールは文字だけで届く
            html: /ご注文ありがとうございました/.test(message.getSubject()) ? message.getBody().slice(0, 390000) : '',
            body: message.getPlainBody().slice(0, 50000),
          });
          if (response.getResponseCode() === 200) {
            sent.push(id);
            if (response.getContentText().indexOf('"authenticated":false') >= 0) console.warn('送り主を確かめられなかったので記録しませんでした', message.getFrom(), message.getSubject());
          } else {
            failed++;
            console.warn('送れませんでした', response.getResponseCode(), response.getContentText().slice(0, 200));
          }
        }
      }
      if (threads.length < 100) { finished = true; break; }
    }
  } finally {
    props.setProperty('askulSentIds', JSON.stringify(sent.slice(-300)));
  }
  if (finished && !failed) {
    props.setProperty('askulDoneUntil', String(startedAt));
    // 見終わった合図。アプリ側は、これが2日来ないと管理者に知らせる。前に経費に入れられなかった分も、ここでもう一度試す。
    postAskulMail({ ping: true });
  }
}
