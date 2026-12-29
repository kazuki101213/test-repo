import { assert, assertEquals } from 'jsr:@std/assert@1.0.19';
import { notificationBody, notificationPayload, appBaseUrls, validSubscription } from './validation.ts';
import { ApplicationServer, exportVapidKeys, importVapidKeys, generateVapidKeys } from 'jsr:@negrel/webpush@0.5.0';

Deno.test('push destinations and keys reject arbitrary/private endpoints', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const sub = { endpoint:'https://web.push.apple.com/example', keys:{ p256dh:b64(raw), auth:b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert(validSubscription(sub));
  assert(validSubscription({ ...sub, endpoint:'https://123.courier.push.apple.com/example' }));
  for (const endpoint of ['http://web.push.apple.com/example','https://localhost/example','https://web.push.apple.com.evil.example/test','https://user:pass@web.push.apple.com/example','https://web.push.apple.com:8443/example']) assert(!validSubscription({ ...sub, endpoint }));
  assert(!validSubscription({ ...sub, keys:{ ...sub.keys, auth:'short' } }));
  assertEquals(notificationBody('reply',2198),'【2198】動作不良への返信があります。');
  assertEquals(notificationBody('photo',2198),'【2198】出品お願いします。');
});

Deno.test('admin notifications retain their task target and app scope', () => {
  const row = { app_kind:'admin',kind:'action',lot_seq:2198,item_id:'item',task_id:'task',task_name:'ヤフオク その他' };
  const action=notificationPayload(row);
  assertEquals(action.body,'【2198】ヤフオク販売のタスクが追加されました。');
  assertEquals(action.taskId,'task');
  assertEquals(notificationPayload({...row,kind:'malfunction'}).body,'【2198】動作不良の報告が届きました。');
  assertEquals(notificationPayload({...row,kind:'photo_review'}).body,'【2198】写真確認のタスクが追加されました。');
  const bid=notificationPayload({...row,kind:'bid_days_off',billing_month:'2027-01-01',task_name:'株式会社吉光：1月の作業日が届きました。作業しない日は 6日（水）です。'});
  assertEquals([bid.body,bid.kind,bid.tag],['株式会社吉光：1月の作業日が届きました。作業しない日は 6日（水）です。','bid_days_off','admin-bid-days-off-2027-01-01']);
  const invoice={...row,kind:'invoice',invoice_staff_id:'staff',billing_month:'2026-10-01',owner_name:'担当者'};
  assertEquals(notificationPayload(invoice).tag,notificationPayload({...invoice,kind:'receipts'}).tag);
  assertEquals(notificationPayload({...row,app_kind:'delivery',kind:'reply'}).body,'【2198】動作不良への返信があります。');
  for (const url of ['https://test-repo-delivery.vercel.app/', 'https://bussan-delivery.vercel.app/']) {
    assert(appBaseUrls.admin.includes(url));
    assert(appBaseUrls.delivery.includes(url));
  }
  assert(!appBaseUrls.delivery.includes('https://bussan-admin.vercel.app/'));
});

Deno.test('VAPID import and real encrypted push request', async () => {
  const vapidKeys = await importVapidKeys(await exportVapidKeys(await generateVapidKeys({ extractable:true })));
  const server = await ApplicationServer.new({ contactInformation:'https://test-repo-delivery.vercel.app/',vapidKeys });
  const clientKeys = await crypto.subtle.generateKey({ name:'ECDH',namedCurve:'P-256' },true,['deriveBits']);
  const p256dh = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('raw',clientKeys.publicKey)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const originalFetch = globalThis.fetch;
  let requests=0;
  globalThis.fetch = (input, init) => {
    requests++;
    assertEquals(String(input),'https://web.push.apple.com/encryption-check');
    assertEquals(init?.method,'POST');
    const headers=new Headers(init?.headers);
    assertEquals(headers.get('Content-Encoding'),'aes128gcm');
    assert(headers.get('Authorization')?.startsWith('vapid '));
    assert(init?.body instanceof Uint8Array || init?.body instanceof ArrayBuffer);
    return Promise.resolve(new Response(null,{status:201}));
  };
  try { await server.subscribe({ endpoint:'https://web.push.apple.com/encryption-check',keys:{p256dh,auth:btoa('1234567890123456')} }).pushTextMessage(JSON.stringify({body:notificationBody('reply',2198)}),{ttl:300}); }
  finally { globalThis.fetch=originalFetch; }
  assertEquals(requests,1);
});

Deno.test('Amazonの購入者からの連絡の通知文', () => {
  const id='11111111-1111-4111-8111-111111111111';
  const withItem=notificationPayload({app_kind:'admin',kind:'buyer_message',lot_seq:2499,task_id:id,task_name:'米田',item_id:id});
  assertEquals(withItem.body,'【2499】Amazonの購入者（米田様）から連絡がありました。');
  assertEquals(withItem.tag,`admin-buyer-message-${id}`);
  assertEquals(withItem.taskId,id);
  assertEquals(notificationPayload({app_kind:'admin',kind:'buyer_message',lot_seq:null as unknown as number,task_id:id,task_name:'MIO'}).body,'Amazonの購入者（MIO様）から連絡がありました。');
});
