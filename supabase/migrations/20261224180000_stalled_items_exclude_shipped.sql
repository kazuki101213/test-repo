-- 2026-12-24 ユーザー指示：「作業が止まっている品物」の商品登録前に、FBA納品で発送済みの品物を入れない。
-- 発送したら、あとはAmazonに届くのを待つだけで、担当者に頼む作業はない。
-- 発送済みは items.shipped_on（FBA納品の発送で入る出荷日）で見分ける。
create or replace function app.stalled_items_text(p_staff uuid)
 returns text
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  first_event timestamptz;
  section record;
  line record;
  head_top constant text := 'お疲れさまです。'||E'\n'||'管理アプリで、作業が止まっている品物をまとめました。';
  head_ask constant text := E'\n'||'お手数ですが、ご確認のうえ作業をお願いします。'||E'\n'||
    'すでに作業が終わっているものは、アプリの状態の更新をお願いします。';
  head constant text := head_top||head_ask;
  total integer := 0;
  foot constant text := E'\n\n'||'よろしくお願いいたします。';
  body text := '';
  shown integer;
  entry text;
begin
  select min(created_at) into first_event from app.inventory_workflow_events;
  for section in
    with cur as (
      select split_part(i.sku,'-',1) as serial, i.status::text as st, i.created_at,
        nullif(trim(p.model_no),'') as model,
        (select max(e.created_at) from app.inventory_workflow_events e
          where e.item_id=i.id and e.to_status=i.status) as ev_at
      from app.items i left join app.products p on p.id=i.product_id
      where i.deliverer_id=p_staff and i.status::text in ('検品中','商品登録前','Amazon返送依頼','受取前')
        -- 商品登録前でも、FBA納品で発送済み（出荷日あり）のものは担当者の作業が残っていないので出さない
        and not (i.status::text='商品登録前' and i.shipped_on is not null)
    ), g as (
      select st, serial,
        coalesce(string_agg(distinct model,'・' order by model),'型番なし') as models,
        floor(extract(epoch from now()-min(coalesce(ev_at,created_at)))/86400)::int as days,
        bool_or(ev_at is null and (first_event is null or created_at<first_event)) as before_data
      from cur group by st, serial
    ), s as (
      select st, count(*) as n,
        jsonb_agg(jsonb_build_object('t',models||'、'||serial||'（'||days||'日'||case when before_data then '以上' else '' end||'）')
          order by days desc, serial) as lines
      from g where days >= case when st='受取前' then 5 else 3 end
      group by st
    )
    select a.st, coalesce(s.n,0) as n, coalesce(s.lines,'[]'::jsonb) as lines
    from unnest(array['検品中','商品登録前','Amazon返送依頼','受取前']) with ordinality a(st,ord)
    left join s on s.st=a.st
    order by a.ord
  loop
    total := total+section.n;
    body := body||E'\n\n'||section.st||'（'||section.n||'件）';
    shown := 0;
    for line in select value->>'t' as t from jsonb_array_elements(section.lines) loop
      exit when shown >= 30;
      entry := E'\n　'||line.t;
      exit when char_length(head||body||entry||foot) > 4600;
      body := body||entry;
      shown := shown+1;
    end loop;
    if section.n > shown then body := body||E'\n　ほか'||(section.n-shown)||'件'; end if;
  end loop;
  -- 全部0件なら、作業のお願いの2行は出さない
  if total=0 then return head_top||body||foot; end if;
  return head||body||foot;
end $function$;
