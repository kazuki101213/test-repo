-- 2026-12-09：Edge関数 purchase-draft-remote（service_role）が仕入れリストを読み、判定を書けるようにする。
-- service_role はサーバー側だけの権限。対象はこの表だけ。
grant select, update on table app.marketplace_purchase_drafts to service_role;
