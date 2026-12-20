-- 商品IDのない予備（Amazon返品から取ったリモコンなど）を付けて在庫登録すると
-- 「予備と付属品の紐づけを確認できません」で止まっていた（2026-12-20）。
-- 仕入先が「Amazon返品」の付属品は、空の商品ID・URLに本体のものを写す決まりがあり、予備の記録（空）と食い違うため。
-- 予備を使う登録の間だけ、本体の商品ID・URLを写さない。予備を使わない登録は従来どおり。
do $$
declare
  fn regprocedure := 'app.enforce_amazon_return_main_item()'::regprocedure;
  def text := replace(pg_get_functiondef(fn), chr(13), '');
  before_text constant text := replace($t$    new.marketplace_item_id := coalesce(new.marketplace_item_id, parent.marketplace_item_id);
    new.marketplace_url := coalesce(new.marketplace_url, parent.marketplace_url);
$t$, chr(13), '');
  after_text constant text := replace($t$    if coalesce(current_setting('app.registering_spare', true), '') <> 'on' then
      new.marketplace_item_id := coalesce(new.marketplace_item_id, parent.marketplace_item_id);
      new.marketplace_url := coalesce(new.marketplace_url, parent.marketplace_url);
    end if;
$t$, chr(13), '');
begin
  if (length(def) - length(replace(def, before_text, ''))) <> length(before_text) then
    raise exception 'enforce_amazon_return_main_item の商品IDの行が想定と違います';
  end if;
  execute replace(def, before_text, after_text);
end $$;

do $$
declare
  fn regprocedure := 'app.register_item_with_spare(jsonb,uuid)'::regprocedure;
  def text := replace(pg_get_functiondef(fn), chr(13), '');
  start_before constant text := replace($t$    v_input.purchaser_id := v_spare.purchaser_id;
  end if;
  insert into app.items $t$, chr(13), '');
  start_after constant text := replace($t$    v_input.purchaser_id := v_spare.purchaser_id;
  end if;
  perform set_config('app.registering_spare', 'on', true);
  insert into app.items $t$, chr(13), '');
  end_before constant text := '  perform app.queue_spare_shipping(p_spare_id,';
  end_after constant text := '  perform set_config(''app.registering_spare'', '''', true);' || chr(10) || end_before;
begin
  if (length(def) - length(replace(def, start_before, ''))) <> length(start_before)
     or (length(def) - length(replace(def, end_before, ''))) <> length(end_before) then
    raise exception 'register_item_with_spare の登録の行が想定と違います';
  end if;
  execute replace(replace(def, start_before, start_after), end_before, end_after);
end $$;
