-- 2026-12-09 ユーザー指示「メルカリのまとめ買いとか、ヤフオクの同梱申請した商品は、もう同梱だから、
-- 仕入れリストから在庫に入れる時に自動的に判断して、仕入れ担当者のコメントで入れればいい」
-- メルカリのまとめ買い：仕入れリストで分けた子の行（同じ bundle_parent_id）を在庫に登録したとき、
-- 子の行が全部「仕入れリスト待ち（draft）」でなくなった時点で、登録済みの商品の番号（lot_seq）が2つ以上なら、
-- その全商品の仕入担当者からのコメント（items.memo）に「2576、2579同梱。」の形の文言を1回だけ足す。
-- ・全部そろってから書くので、3点以上でも途中の文言（「A、B同梱。」）が残らない（Codex 指摘）。
-- ・同時に登録しても漏れないよう、親の行をロックして順番に処理する（Codex 指摘）。
-- ・文言が既にあれば何もしない。既存コメントは消さず「 / 」で後ろに足す。
-- ヤフオクの同梱（まとめて取引）は、落札時点の仕入れリストには同梱の情報が無い。発送されると代表の追跡番号が
-- 同梱の全商品に記録されるので、毎時の同じ追跡番号の仕組み（auto-bundle-memo）で入る。
-- どちらも同じ書き方なので、後で追跡番号の仕組みが同じ組を見ても二重には入らない。

create or replace function app.add_bundle_memo_on_register()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lots integer[];
  v_phrase text;
begin
  -- 同じまとめ買いの登録を順番に処理する（ロックの後の文は、先に終わった登録の結果が見える）
  perform 1 from app.marketplace_purchase_drafts p where p.id = new.bundle_parent_id for update;
  if exists (select 1 from app.marketplace_purchase_drafts d
             where d.bundle_parent_id = new.bundle_parent_id and d.state = 'draft') then
    return new;
  end if;
  select array_agg(distinct i.lot_seq order by i.lot_seq) into v_lots
  from app.marketplace_purchase_drafts d
  join app.items i on i.id = d.registered_item_id
  where d.bundle_parent_id = new.bundle_parent_id and d.state = 'registered';
  if coalesce(array_length(v_lots, 1), 0) < 2 then return new; end if;
  v_phrase := array_to_string(v_lots, '、') || '同梱';
  update app.items i
     set memo = case when nullif(btrim(coalesce(i.memo, '')), '') is null then v_phrase || '。'
                     else i.memo || ' / ' || v_phrase || '。' end
   where i.id in (select d.registered_item_id from app.marketplace_purchase_drafts d
                  where d.bundle_parent_id = new.bundle_parent_id and d.state = 'registered')
     and position(v_phrase in coalesce(i.memo, '')) = 0;
  return new;
end
$$;
revoke all on function app.add_bundle_memo_on_register() from public, anon, authenticated;

-- 子の行が仕入れリスト待ち（draft）から別の状態（登録・外すなど）になったときに動く
drop trigger if exists marketplace_purchase_drafts_bundle_memo on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_bundle_memo
  after update of state on app.marketplace_purchase_drafts
  for each row
  when (new.bundle_parent_id is not null and old.state = 'draft' and new.state <> 'draft')
  execute function app.add_bundle_memo_on_register();
