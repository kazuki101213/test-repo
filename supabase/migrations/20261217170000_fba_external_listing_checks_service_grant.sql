-- 2026-12-17 定期処理（サービスロール）が確認結果を書けなかったので、書き込みの権限を付ける。
grant select, insert, update on app.amazon_external_listing_checks to service_role;
