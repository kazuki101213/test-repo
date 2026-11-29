-- Amazon商品リスト登録（拡張機能）が、管理アプリに登録済みのKeepa APIキー（価格巡回と同じ）を使えるようにする（2026-11-30 ユーザー指定）。
-- 管理者でログインしているときだけ返す。それ以外は null。
create or replace function app.catalog_keepa_key()
returns text
language plpgsql stable security definer set search_path to ''
as $$
begin
  if not coalesce(app.is_admin(), false) then return null; end if;
  return (select decrypted_secret from vault.decrypted_secrets where name = 'keepa_api_key' limit 1);
end;
$$;
revoke all on function app.catalog_keepa_key() from public, anon;
grant execute on function app.catalog_keepa_key() to authenticated;
