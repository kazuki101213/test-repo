-- 3アプリ化 第4段階：担当者の並び・選択肢の初期値が、今までのプログラムの一覧と同じこと（決まった値と比べる）。
do $$
begin
  if (select string_agg(code || ':' || roster_order, ',' order by roster_order) from app.staff where roster_order is not null)
     is distinct from (select string_agg(v.code || ':' || v.ord, ',' order by v.ord)
                         from (values ('AA',1),('DD',2),('EE',3),('HH',4),('II',5),('KK',6),('LL',7),('MM',8)) v(code, ord)
                         where exists (select 1 from app.staff s where s.code = v.code)) then
    raise exception '担当者の並び順が今までの一覧と違います';
  end if;
  if (select coalesce(string_agg(code, ',' order by code), '') from app.staff where not assignable)
     is distinct from (select coalesce(string_agg(code, ',' order by code), '') from app.staff where code in ('KK','OO')) then
    raise exception '選べない担当者が KK・OO ではありません';
  end if;
  if (select coalesce(string_agg(code, ',' order by code), '') from app.staff where inventory_purchaser)
     is distinct from (select coalesce(string_agg(code, ',' order by code), '') from app.staff where code in ('AA','OO')) then
    raise exception '仕入担当の絞り込みが AA・OO ではありません';
  end if;
  if not exists (select 1 from app.staff where code = 'AA' and roster_order = 1) then raise exception 'AA の並び順がありません'; end if;
end $$;
