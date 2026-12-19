-- 一回りだけ10%の制限を外す印（2026-12-19）
begin;
select set_config('request.jwt.claim.sub','11111111-1111-1111-1111-111111111111',true);
do $$
declare v_id uuid; v_free boolean;
begin
  insert into app.products (asin, model_no, maker, list_price, payout_estimate, shipping_category)
  values ('BGAPFREE01', 'GAP-1', 'SONY', 20000, 17000, '小') returning id into v_id;
  delete from app.price_patrol_checks where product_id = v_id;
  select gap_free into v_free from app.price_patrol_due_all(60) where id = v_id;
  if v_free is distinct from false then raise exception '後から登録した商品に印が付いている: %', v_free; end if;
  insert into app.price_patrol_gap_free (product_id) values (v_id);
  select gap_free into v_free from app.price_patrol_due_all(60) where id = v_id;
  if v_free is distinct from true then raise exception '印が返らない: %', v_free; end if;
  perform app.price_patrol_record(v_id, 'keepa', 30000, '手数料の見積もり失敗（反映しない）', '{}'::jsonb, null);
  if not exists (select 1 from app.price_patrol_gap_free where product_id = v_id) then raise exception '失敗したのに印が消えた'; end if;
  perform app.price_patrol_record(v_id, 'keepa', 30000, '値上げ', '{}'::jsonb, 'エラー');
  if not exists (select 1 from app.price_patrol_gap_free where product_id = v_id) then raise exception 'エラーがあるのに印が消えた'; end if;
  perform app.price_patrol_record(v_id, 'keepa', 30000, '値上げ', '{}'::jsonb, null);
  if exists (select 1 from app.price_patrol_gap_free where product_id = v_id) then raise exception '確かめ終わったのに印が残った'; end if;
  if has_function_privilege('authenticated', 'app.price_patrol_due_all(integer)', 'execute')
     or has_table_privilege('authenticated', 'app.price_patrol_gap_free', 'select') then raise exception '権限が広い'; end if;
end $$;
rollback;
