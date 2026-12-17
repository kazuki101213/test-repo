-- 3アプリ化 第4段階（2026-12-17）：担当者の一覧の並び・選択肢を、プログラムのコードの一覧ではなく担当者の表で決める。
-- お二人のアプリで新しい担当者を足したとき、表に並び順を入れれば選択肢に出るようにするため。
-- 長部のアプリでは、今のプログラムの一覧と同じ値を入れるので、画面の並び・選択肢は変わらない。

alter table app.staff
  add column if not exists roster_order smallint,
  add column if not exists assignable boolean not null default true,
  add column if not exists inventory_purchaser boolean not null default false;
comment on column app.staff.roster_order is '担当者一覧の並び順。空なら一覧・選択肢に出さない（管理者は並び順が空でも最後に出る）。';
comment on column app.staff.assignable is '商品の納品担当者として選べるか。';
comment on column app.staff.inventory_purchaser is '在庫の「仕入担当」の絞り込みに出すか。';

-- 今のプログラムの一覧（AA, DD, EE, HH, II, KK, LL, MM の順）と同じにする。まだ一度も並び順が入っていないときだけ。
do $$
begin
  if not exists (select 1 from app.staff where roster_order is not null) then
    update app.staff s set roster_order = v.ord
      from (values ('AA',1),('DD',2),('EE',3),('HH',4),('II',5),('KK',6),('LL',7),('MM',8)) v(code, ord)
     where s.code = v.code;
    update app.staff set assignable = false where code in ('KK','OO');
    update app.staff set inventory_purchaser = true where code in ('AA','OO');
  end if;
end $$;
