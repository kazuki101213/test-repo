-- 2026-12-03：Amazonへ送る前のFBA納品の下書きから商品を外す（危険物の受け入れ先がない商品など）。
-- 下書きの箱情報の書き換えと、商品の予約（fba_inbound_items の行）の削除を1つのトランザクションで行う。
-- 商品の状態（items.status）は下書きに入れても変わらないので、行を消せば在庫で選び直せる。
create function app.remove_fba_inbound_draft_items(p_plan uuid,p_revision integer,p_items uuid[],p_work jsonb)
returns boolean language plpgsql set search_path='' as $$
declare v_removed integer;
begin
 if coalesce(cardinality(p_items),0)<1 or p_work is null or jsonb_typeof(p_work)<>'object' then
  raise exception '外す商品を選んでください。' using errcode='22023';
 end if;
 update app.fba_inbound_plans set work=p_work,revision=revision+1,updated_at=now()
 where id=p_plan and revision=p_revision and stage='draft' and pending is null and amazon_id is null;
 if not found then return false; end if;
 delete from app.fba_inbound_items where plan_id=p_plan and item_id=any(p_items) and released_at is null and published_at is null;
 get diagnostics v_removed=row_count;
 if v_removed<>(select count(distinct a) from unnest(p_items) a) then
  raise exception '外す商品を確認できません。画面を更新してください。' using errcode='22023';
 end if;
 if not exists(select 1 from app.fba_inbound_items where plan_id=p_plan) then
  raise exception 'すべての商品は外せません。この納品を取り消してください。' using errcode='22023';
 end if;
 return true;
end $$;
revoke all on function app.remove_fba_inbound_draft_items(uuid,integer,uuid[],jsonb) from public,anon,authenticated;
grant execute on function app.remove_fba_inbound_draft_items(uuid,integer,uuid[],jsonb) to service_role;
