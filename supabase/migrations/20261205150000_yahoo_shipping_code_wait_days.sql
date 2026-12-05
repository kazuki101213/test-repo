-- 2026-12-05 ユーザー指摘（2525「発送コード取得が止まりました：…発行欄がまだありません」）：
-- 落札者の支払い・配送方法の選択を待つあいだ、20分おきに24回（約8時間）で諦めて通知していた。
-- ヤフオクの支払期限は落札から数日あるため、8時間では待っているだけなのに「止まりました」と通知され、
-- そのあと落札者が支払っても発送コードが自動で出なかった。
-- 変更：最初の待ちから7日間は待ち続ける（はじめの24回は20分おき、そのあとは2時間おき）。
-- 通知は7日たっても発行欄が出ないときだけ（待っているあいだは通知しない）。7日を過ぎたら最後に1回だけやり直し、
-- その結果（まだ発行欄が無ければ失敗）で通知が出る。そのあとはやり直さない。
do $rewrite$
declare
  r record;
  src text;
  next_src text;
begin
  for r in select * from (values
    ('app.queue_packed_shipping_code(uuid)',
     $a$select i.sales_channel='ヤフオク' and count(*) between 1 and 23$a$,
     $b$select i.sales_channel='ヤフオク' and count(*) >= 1
    and (min(p.finished_at) > clock_timestamp()-interval '7 days' or max(p.finished_at) < min(p.finished_at)+interval '7 days')$b$),
    ('app.queue_packed_shipping_code(uuid)',
     $a$and coalesce(max(p.finished_at),'-infinity'::timestamptz) < clock_timestamp()-interval '20 minutes'$a$,
     $b$and coalesce(max(p.finished_at),'-infinity'::timestamptz) < clock_timestamp()-case when count(*) < 24 then interval '20 minutes' else interval '2 hours' end$b$),
    ('app.notify_operation_failure()',
     $a$and (select count(*) from app.seller_operations p$a$,
     $b$and (select coalesce(min(p.finished_at), clock_timestamp()) from app.seller_operations p$b$),
    ('app.notify_operation_failure()',
     $a$and app.yahoo_shipping_code_waiting_failure(p)) < 24 then$a$,
     $b$and app.yahoo_shipping_code_waiting_failure(p)) > clock_timestamp() - interval '7 days' then$b$)
  ) as t(obj, old_text, new_text)
  loop
    src := pg_get_functiondef(r.obj::regprocedure);
    if strpos(src, r.old_text) = 0 then
      raise exception '置き換え先が見つかりません: % / %', r.obj, r.old_text;
    end if;
    next_src := replace(src, r.old_text, r.new_text);
    execute next_src;
  end loop;
end
$rewrite$;
