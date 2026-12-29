-- 2026-12-29 ユーザー指示「リモコンの写真と相違ある場合は 写真相違 と記載」：
-- 説明文ではリモコンが付かないのに、写真にはリモコンが写っている出品を「写真相違」として残せるようにする。
-- 今ある判定（あり／なし／不明）は変えない。
alter table app.marketplace_purchase_drafts drop constraint if exists marketplace_purchase_drafts_remote_status_check;
alter table app.marketplace_purchase_drafts add constraint marketplace_purchase_drafts_remote_status_check
  check (remote_status is null or remote_status in ('あり','なし','不明','写真相違'));
comment on column app.marketplace_purchase_drafts.remote_status is 'ブルーレイレコーダーのリモコン付属（Gemini判定：あり／なし／不明／写真相違）';
