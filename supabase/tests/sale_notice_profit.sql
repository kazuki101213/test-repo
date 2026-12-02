begin;
-- 2026-12-03：「売れました」通知に利益の金額を足す（日別売上の見込み利益と同じ計算）
do $$
declare fixture_id uuid; msg text;
begin
  -- ヤフオクで売れた：振込見込み＝売値−10%、利益＝振込見込み−仕入
  insert into app.items(lot_seq,purchaser_id,deliverer_id,purchased_at,title,cost_amount,marketplace,sales_channel)
    select 989693,p.id,d.id,current_date,'Profit fixture',10000,'ヤフオク','ヤフオク'
    from app.staff p,app.staff d where p.code='AA' and d.code='DD' returning id into strict fixture_id;
  perform app.record_sale_notice('["profit-test","1"]', fixture_id, 'ヤフオク1で売れました｜【989693】Profit fixture｜20,000円', 20000);
  select message into strict msg from app.sale_notices where source_key='["profit-test","1"]';
  if msg <> 'ヤフオク1で売れました｜【989693】Profit fixture｜20,000円｜8,000円／40.0%' then
    raise exception 'profit suffix wrong: %', msg;
  end if;
  if (select sale_price from app.sale_notices where source_key='["profit-test","1"]') <> 20000 then
    raise exception 'sale price must still be recorded';
  end if;
  -- 赤字はマイナスで出す
  perform app.record_sale_notice('["profit-test","2"]', fixture_id, 'ヤフオク1で売れました｜【989693】Profit fixture｜5,000円', 5000);
  select message into strict msg from app.sale_notices where source_key='["profit-test","2"]';
  if msg not like '%｜-5,500円／-110.0%' then raise exception 'negative profit wrong: %', msg; end if;
  -- 売値が無いとき・売れました以外の通知は今までどおり
  perform app.record_sale_notice('["profit-test","3"]', fixture_id, 'ヤフオク1で売れました｜【989693】Profit fixture', null);
  select message into strict msg from app.sale_notices where source_key='["profit-test","3"]';
  if msg <> 'ヤフオク1で売れました｜【989693】Profit fixture' then raise exception 'no price must not add profit: %', msg; end if;
  perform app.record_sale_notice('["profit-test","4"]', fixture_id, '別の通知', 1000);
  select message into strict msg from app.sale_notices where source_key='["profit-test","4"]';
  if msg <> '別の通知' then raise exception 'other notices must not change: %', msg; end if;
  -- 長い通知でも250文字以内で、利益は最後に残る
  perform app.record_sale_notice('["profit-test","5"]', fixture_id, 'ヤフオク1で売れました｜' || repeat('あ', 260), 20000);
  select message into strict msg from app.sale_notices where source_key='["profit-test","5"]';
  if length(msg) > 250 or msg not like '%｜8,000円／40.0%' then raise exception 'long message wrong: %', msg; end if;
end $$;
rollback;
