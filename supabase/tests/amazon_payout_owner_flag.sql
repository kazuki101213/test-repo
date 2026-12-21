-- 3アプリ化：Amazonの入金の担当は、決め打ちの AA ではなく持ち主（is_owner）に付く。
do $$
begin
  -- 長部のアプリ（持ち主 AA）では今までと同じ。
  if app.amazon_payout_owner_code(null, 'Amazon1') <> 'AA' then raise exception 'SKUなしのAmazon1がAAではありません'; end if;
  if app.amazon_payout_owner_code(null, 'Amazon2') <> 'OO' then raise exception 'SKUなしのAmazon2がOOではありません'; end if;
  if app.amazon_payout_owner_code('X-EE123', 'Amazon2') <> 'AA' then raise exception 'EEの分がAAではありません'; end if;
  if app.amazon_payout_owner_code('X-II123', 'Amazon2') <> 'II' then raise exception 'SKUの担当が使われていません'; end if;
  if app.amazon_payout_owner_code(null, 'Amazon2', 'ServiceFee', 'Subscription') <> 'AA' then raise exception '月額利用料がAAではありません'; end if;
  if app.amazon_payout_owner_code(null, 'Amazon2', 'Order', 'x') <> 'OO' then raise exception '通常の取引がOOではありません'; end if;

  -- 持ち主を別の人に移したアプリ（お二人のアプリの代わり）では、その人に付く。
  update app.staff set is_owner = false where is_owner;
  insert into app.staff(code, name, role, is_owner) values ('QY', 'tenant owner fixture', 'admin', true);
  if app.amazon_payout_owner_code(null, 'Amazon1') <> 'QY' then raise exception 'SKUなしが持ち主に付きません'; end if;
  if app.amazon_payout_owner_code('X-EE123', 'Amazon1') <> 'QY' then raise exception 'EEの分が持ち主に付きません'; end if;
  if app.amazon_payout_owner_code(null, 'Amazon1', 'ServiceFee', 'FBAStorageBilling') <> 'QY' then raise exception '保管料が持ち主に付きません'; end if;
  if pg_get_functiondef('app.read_amazon_payout_summary()'::regprocedure) !~ 's\.is_owner or s\.code in' then raise exception '担当一覧に持ち主が入っていません'; end if;

  -- 元に戻す。
  delete from app.staff where code = 'QY';
  update app.staff set is_owner = true where code = 'AA';
end $$;
