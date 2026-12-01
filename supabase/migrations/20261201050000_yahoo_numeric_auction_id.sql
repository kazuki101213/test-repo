-- 2026-12-01 2527：ヤフオクが出品した商品に、先頭の英字が無い数字10桁の商品ID（例 1254423098）を付けるようになった。
-- 出品者側の関数は「英字＋数字」（例 r1253941971）しか受け付けず、出品・販売の確認が止まっていた。
-- 「[a-z][0-9]+」の判定に「数字10桁」も加える（メルカリの m[0-9]+ は対象外）。
do $$
declare r record; d text;
begin
  for r in
    select p.oid from pg_proc p
     where p.pronamespace = 'app'::regnamespace
       and p.proname in ('clear_prior_trade_shipping_date','observe_fleamarket_sale_notice','seller_feedback_record',
                         'extension_finish_seller_operation','sync_seller_observation',
                         'extension_finish_listing_result_check','request_listing_result_check')
  loop
    d := pg_get_functiondef(r.oid);
    if position('[a-z][0-9]+' in d) > 0 then
      execute replace(d, '[a-z][0-9]+', '(?:[a-z][0-9]+|[0-9]{10})');
    end if;
  end loop;
end $$;
