-- 2026-12-20：説明文づくり（listing-memo-notes）が、納品担当者のコメントと最新の報告をサーバーで読めるようにする（使う列を読むだけ）。
grant select (item_id,author_id,body,task_kind,created_at) on app.item_comments to service_role;
grant select (id,item_id,action,created_at) on app.inventory_workflow_events to service_role;
