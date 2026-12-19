-- 2026-12-19 ユーザー指示「仕入れリストの段階で石嶋俊紀にしてください。在庫登録はこっちでする」。
-- 仕入れリストで仕入担当者を選んでおき、在庫登録の画面を開いたときに最初から入れる。
-- 空のときは今までどおり（登録する人が入る）。権限は表の既存の決まり（管理者だけ更新）のまま。
alter table app.marketplace_purchase_drafts
  add column if not exists purchaser_id uuid references app.staff(id) on delete set null;

-- まとめ買いを商品ごとに分けるとき、元の行で選んだ仕入担当者を引き継ぐ。
create or replace function app.inherit_purchase_draft_purchaser()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.purchaser_id is null then
    select d.purchaser_id into new.purchaser_id from app.marketplace_purchase_drafts d where d.id = new.bundle_parent_id;
  end if;
  return new;
end;
$$;
revoke all on function app.inherit_purchase_draft_purchaser() from public, anon, authenticated;

drop trigger if exists marketplace_purchase_drafts_inherit_purchaser on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_inherit_purchaser
  before insert on app.marketplace_purchase_drafts
  for each row when (new.bundle_parent_id is not null)
  execute function app.inherit_purchase_draft_purchaser();
