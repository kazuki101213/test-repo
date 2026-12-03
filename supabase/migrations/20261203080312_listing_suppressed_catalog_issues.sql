-- 2026-12-03：Amazon出品で「カタログ側の表示エラー（こちらが送っていない項目）」とみなして止めなかったエラーを、登録確認のときに記録する。
-- 後から、どのエラーを止めずに通したかを確認できるようにするため。書くのは amazon-listing-submit（service_role）だけ。
alter table app.amazon_listing_submissions add column if not exists suppressed_catalog_issues jsonb;
comment on column app.amazon_listing_submissions.suppressed_catalog_issues is 'カタログ側とみなして止めなかったAmazonのエラー（code・attributeNames・message）。登録確認時に記録。';
