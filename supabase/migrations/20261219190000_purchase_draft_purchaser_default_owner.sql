-- 2026-12-19 ユーザー指示「仕入れリストの仕入れ担当者は、メルカリ1・2、ヤフオク1・2などは全部長部一輝。指示があったもの以外は」。
-- 取り込んだ行の仕入担当者に、最初からアプリの持ち主（app.staff.is_owner）を入れる。
-- まとめ買いを分けた行は元の行を引き継ぐ。人が選んだものは変えない。
create or replace function app.inherit_purchase_draft_purchaser()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.purchaser_id is null and new.bundle_parent_id is not null then
    select d.purchaser_id into new.purchaser_id from app.marketplace_purchase_drafts d where d.id = new.bundle_parent_id;
  end if;
  if new.purchaser_id is null then
    select s.id into new.purchaser_id from app.staff s where s.is_owner and s.is_active order by s.code limit 1;
  end if;
  return new;
end;
$$;
revoke all on function app.inherit_purchase_draft_purchaser() from public, anon, authenticated;

drop trigger if exists marketplace_purchase_drafts_inherit_purchaser on app.marketplace_purchase_drafts;
create trigger marketplace_purchase_drafts_inherit_purchaser
  before insert on app.marketplace_purchase_drafts
  for each row execute function app.inherit_purchase_draft_purchaser();

-- 今、仕入れリストに並んでいる「未設定」の行だけ。選んである行はそのまま。
update app.marketplace_purchase_drafts d
   set purchaser_id = (select s.id from app.staff s where s.is_owner and s.is_active order by s.code limit 1)
 where d.state = 'draft' and d.purchaser_id is null;
