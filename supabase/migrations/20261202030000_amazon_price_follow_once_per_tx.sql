-- 1回の変更（同じ取引の中の連鎖した更新）で何度も呼ばないよう、取引ごとに1回だけ呼ぶ。
-- 呼び出しは確定後に送られ、関数はそのときの対象をまとめて処理するので1回で足りる。
create or replace function app.amazon_price_follow_after_items_update()
returns trigger
language plpgsql security definer
set search_path to 'pg_catalog', 'app'
as $$
begin
  if coalesce(current_setting('app.amazon_price_follow_kicked', true), '') = '1' then return null; end if;
  if exists (
    select 1 from new_rows n join old_rows o on o.id = n.id
     where n.planned_price is distinct from o.planned_price
       and n.status in ('受取前', '検品中', '商品登録前')
  ) then
    perform set_config('app.amazon_price_follow_kicked', '1', true);
    perform app.amazon_price_follow_kick();
  end if;
  return null;
end;
$$;
revoke all on function app.amazon_price_follow_after_items_update() from public, anon, authenticated;
