-- 利益率は販売価格（販売想定金額）に対する割合（2026-11-29 ユーザー指定）。
-- 仕入れ目標金額 ＝ 振込想定金額 － 販売想定金額 × 利益率%（これまでは 振込想定金額 × (100 － 利益率)% で、振込に対する割合になっていた）。
-- 利益率が空欄のときの決まり（振込1万円以下23%／5万円以下20%／それ以上17%）はそのまま。
-- これまでの決まりどおり（1円の端数差まで）の仕入れ目標金額だけを計算し直し、手で入れた値は残す。変える前の値は控えに残す。

create table if not exists app.backup_20261129_target_cost as
select 'product'::text as kind, id, list_price, payout_estimate, target_profit_rate, target_cost, now() as backed_up_at
from app.products
where list_price is not null and payout_estimate is not null and target_cost is not null
  and abs(target_cost - round(payout_estimate * (100 - coalesce(target_profit_rate,
        case when payout_estimate <= 10000 then 23 when payout_estimate <= 50000 then 20 else 17 end)) / 100.0)) <= 1
union all
select 'option', id, list_price, payout_estimate, target_profit_rate, target_cost, now()
from app.product_options
where list_price is not null and payout_estimate is not null and target_cost is not null
  and abs(target_cost - round(payout_estimate * (100 - coalesce(target_profit_rate,
        case when payout_estimate <= 10000 then 23 when payout_estimate <= 50000 then 20 else 17 end)) / 100.0)) <= 1;
alter table app.backup_20261129_target_cost enable row level security;

update app.products p
   set target_cost = greatest(0, b.payout_estimate - round(b.list_price * coalesce(b.target_profit_rate,
         case when b.payout_estimate <= 10000 then 23 when b.payout_estimate <= 50000 then 20 else 17 end) / 100.0))::bigint
  from app.backup_20261129_target_cost b
 where b.kind = 'product' and b.id = p.id
   and p.list_price = b.list_price and p.payout_estimate = b.payout_estimate and p.target_cost = b.target_cost;

update app.product_options o
   set target_cost = greatest(0, b.payout_estimate - round(b.list_price * coalesce(b.target_profit_rate,
         case when b.payout_estimate <= 10000 then 23 when b.payout_estimate <= 50000 then 20 else 17 end) / 100.0))::bigint
  from app.backup_20261129_target_cost b
 where b.kind = 'option' and b.id = o.id
   and o.list_price = b.list_price and o.payout_estimate = b.payout_estimate and o.target_cost = b.target_cost;
