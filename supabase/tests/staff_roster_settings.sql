-- 3アプリ化 第4段階：担当者の並び・選択肢の初期値が、今までのプログラムの一覧と同じこと。
do $$
begin
  if (select string_agg(code, ',' order by roster_order) from app.staff where roster_order is not null)
     is distinct from (select string_agg(code, ',' order by code) from app.staff where code in ('AA','DD','EE','HH','II','KK','LL','MM')) then
    raise exception '担当者の並び順が今までの一覧と違います';
  end if;
  if exists (select 1 from app.staff where not assignable and code not in ('KK','OO')) then raise exception '選べない担当者が違います'; end if;
  if exists (select 1 from app.staff where inventory_purchaser and code not in ('AA','OO')) then raise exception '仕入担当の絞り込みが違います'; end if;
end $$;
