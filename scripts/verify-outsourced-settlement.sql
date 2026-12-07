-- 2026-12-07 アカウント外注の精算：月の区切り（日本時間の振込日）・振込失敗は数えない・マイナスは合計に入れない・利用料を引く・期限は翌月10日・管理者だけ。
begin;
insert into app.amazon_payout_groups(account_key, group_id, account_label, processing_status, fund_transfer_status, total, currency, fund_transfer_date, group_start, group_end, fetched_at, trace_id)
values
 ('t-acct','g-oct-end','TestOutsource','Closed','Succeeded',1000,'JPY','2026-10-31 14:59:00+00','2026-10-25','2026-10-31 14:59:00+00',now(),'T0'),   -- 10/31 23:59 JST → 10月
 ('t-acct','g-nov-1','TestOutsource','Closed','Succeeded',113225,'JPY','2026-10-31 15:00:00+00','2026-10-25','2026-10-31 15:00:00+00',now(),'T1'), -- 11/1 0:00 JST → 11月
 ('t-acct','g-nov-fail','TestOutsource','Closed','Failed',61013,'JPY','2026-11-10 05:00:00+00','2026-11-01','2026-11-10',now(),null),
 ('t-acct','g-nov-2','TestOutsource','Closed','Succeeded',143969,'JPY','2026-11-28 05:00:00+00','2026-11-10','2026-11-28',now(),'T2'),
 ('t-acct','g-nov-card','TestOutsource','Closed','Unknown',-832,'JPY','2026-11-13 05:00:00+00','2026-11-01','2026-11-13',now(),null),
 ('t-acct','g-nov-open','TestOutsource','Open',null,5000,'JPY','2026-11-20 05:00:00+00','2026-11-20',null,now(),null),
 ('t-acct','g-dec','TestOutsource','Closed','Processing',7000,'JPY','2026-11-30 15:00:00+00','2026-11-28','2026-11-30 15:00:00+00',now(),'T3');
insert into app.outsourced_amazon_accounts(id, account_label, holder_name) values ('00000000-0000-4000-8000-0000000000aa','TestOutsource','テスト');

-- 管理者でなければ読めない（納品担当者）
select set_config('request.jwt.claims',jsonb_build_object('sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role<>'admin' and s.is_active order by p.user_id limit 1),'role','authenticated')::text,true);
set local role authenticated;
do $$ begin
  perform app.read_outsourced_settlement('00000000-0000-4000-8000-0000000000aa', '2026-11-01');
  raise exception 'non-admin could read';
exception when insufficient_privilege then null; end $$;
do $$ begin assert not exists(select 1 from app.outsourced_amazon_accounts), 'non-admin sees accounts'; end $$;
reset role;

-- 管理者
select set_config('request.jwt.claims',jsonb_build_object('sub',(select p.user_id from app.profiles p join app.staff s on s.id=p.staff_id where s.role='admin' and s.is_active order by p.user_id limit 1),'role','authenticated')::text,true);
set local role authenticated;
do $$
declare r jsonb;
begin
  assert app.is_admin();
  assert not has_function_privilege('anon','app.read_outsourced_settlement(uuid,date)','execute');
  r := app.read_outsourced_settlement('00000000-0000-4000-8000-0000000000aa', '2026-11-01');
  assert (r->>'total')::numeric = 113225 + 143969, 'total '||r::text;
  assert (r->>'fee')::numeric = 5000 and (r->>'amount')::numeric = 113225 + 143969 - 5000, 'amount';
  assert r->>'due_date' = '2026-12-10' and r->>'closing_date' = '2026-11-30', 'dates';
  assert jsonb_array_length(r->'payouts') = 3, 'payouts '||(r->'payouts')::text; -- 11/1 0:00, カード請求, 11/28（10/31 23:59・失敗・未締め・12/1 0:00 は入らない）
  assert not exists(select 1 from jsonb_array_elements(r->'payouts') p where p->>'group_id' = 'g-nov-card' and (p->>'counted')::boolean), 'card counted';
  assert (r->>'tax')::numeric = floor((113225 + 143969) * 10 / 110.0), 'tax';
  r := app.read_outsourced_settlement('00000000-0000-4000-8000-0000000000aa', '2026-12-01');
  assert (r->>'total')::numeric = 7000, 'december';
  r := app.read_outsourced_settlement('00000000-0000-4000-8000-0000000000aa', '2026-10-01');
  assert (r->>'total')::numeric = 1000, 'october';
  begin perform app.read_outsourced_settlement('00000000-0000-4000-8000-0000000000aa', '2026-11-15'); assert false, 'mid-month accepted';
  exception when raise_exception then null; end;
end $$;
rollback;
