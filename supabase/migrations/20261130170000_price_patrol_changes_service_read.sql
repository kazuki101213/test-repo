-- 価格巡回の手動実行（2026-11-30 特別対応）で、巡回が書き換える前の価格を変更履歴から読むため。
grant select on app.price_patrol_changes to service_role;
