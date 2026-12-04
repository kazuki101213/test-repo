-- 2026-12-04 ユーザー指摘「無視しても、どうやってわかるの？通知も何も来てない」：iPhoneのntfyはボタンを押しても何も表示しない。
-- フリマウォッチは無視リストの ignored_at の変化を見て「無視にしました」の確認通知を送るので、すでに無視済みの商品をもう一度押したときも ignored_at を新しくする。
create or replace function public.watch_notice_ignore_item(p_item text, p_sig text)
returns jsonb language plpgsql volatile security definer set search_path to '' as $$
declare v_secret bytea; v_expected text;
begin
  if p_item is null or p_item !~ '^[A-Za-z0-9_-]{1,100}$' or p_sig is null or p_sig !~ '^[0-9a-f]{64}$' then
    raise exception '無視ボタンの内容が正しくありません。' using errcode = '22023';
  end if;
  select secret into v_secret from app.watch_notice_keys where id = 1;
  if v_secret is null then raise exception '無視ボタンの鍵が設定されていません。' using errcode = '42501'; end if;
  v_expected := encode(extensions.hmac(convert_to('watch-ignore:v1:' || p_item, 'UTF8'), v_secret, 'sha256'), 'hex');
  if extensions.digest(v_expected, 'sha256') <> extensions.digest(p_sig, 'sha256') then
    raise exception '無視ボタンの署名が正しくありません。' using errcode = '42501';
  end if;
  insert into app.watch_ignored_items(item_id, ignored_at) values (p_item, clock_timestamp()) on conflict (item_id) do update set ignored_at = clock_timestamp();
  return jsonb_build_object('ignored', true, 'item_id', p_item);
end $$;
revoke all on function public.watch_notice_ignore_item(text, text) from public;
grant execute on function public.watch_notice_ignore_item(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
