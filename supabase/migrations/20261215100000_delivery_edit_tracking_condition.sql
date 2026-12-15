-- 2026-12-15 ユーザー指示：納品アプリからも追跡番号とコンディションを変えられるようにする。
-- 画面は update_delivery_fields を使う。担当の商品（または管理者）だけ変えられる決まりはそのまま（assert_can_work_on）。
-- 誰が変えたかは app.items の items_audit トリガーで audit_log.changed_by に残る。
-- ここでは追跡番号の書き方だけを確かめる：前後の空白を取り、空なら変えない。改行や長すぎる値は受け付けない。
create or replace function app.update_delivery_fields(
  p_item_id uuid,
  p_accessories text default null,
  p_condition app.item_condition default null,
  p_tracking_no text default null,
  p_memo text default null
) returns app.items
language plpgsql security definer set search_path = app, public as $$
declare
  v_item app.items;
  v_tracking text := nullif(btrim(p_tracking_no), '');
begin
  perform app.assert_can_work_on(p_item_id);

  if v_tracking is not null and (length(v_tracking) > 40 or v_tracking !~ '^[0-9A-Za-z-]+$') then
    raise exception '追跡番号は数字・英字・ハイフンの40文字までで入れてください' using errcode = '22023';
  end if;

  update app.items set
    accessories = coalesce(p_accessories, accessories),
    condition   = coalesce(p_condition, condition),
    tracking_no = coalesce(v_tracking, tracking_no),
    memo        = coalesce(p_memo, memo)
  where id = p_item_id
  returning * into v_item;

  return v_item;
end;
$$;
revoke all on function app.update_delivery_fields(uuid,text,app.item_condition,text,text) from public, anon;
grant execute on function app.update_delivery_fields(uuid,text,app.item_condition,text,text) to authenticated;
