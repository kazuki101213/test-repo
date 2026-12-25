-- 2026-12-25 ユーザー指示「写真見る限り型番書いてあるから、そこまで確認できないのかな」→「仕組みを足して」：
-- 仕入れリストの型番が題名・説明文から決まらない本体の行は、商品ページの写真の型番ラベル（銘板）を Gemini に読ませる。
-- 拡張機能は今の「写真で判定（variant）」の流れのまま（同じタブ・1アカウント最大5件・1件3回まで、1時間あける）。
-- 読んだ型番は DB（purchase_draft_model_apply）が、商品リストの型番とぴったり同じか・題名の型番と食い違わないかを確かめてから入れる。
-- 例：m34996312011「Panasonic ディーガDMR-BCW」は写真6枚目のラベルが DMR-BCW560 だった。

-- 対象：色違い・種類違いの候補が2つ以上ある行（今まで）＋型番が決まっていない本体の行（今回）。
-- 型番が決まっていない行は、題名・説明文での照合が済んでから（メルカリ・Yahoo!フリマ・ラクマは説明文を読んだ印がある行。ヤフオクは説明文を読まない作りなのでそのまま）。
create or replace function app.purchase_draft_variant_targets(p_marketplace text, p_account_label text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
 if not(auth.uid() is not null and app.is_admin()) then raise exception '管理者認証が必要です'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'marketplace_item_id',t.marketplace_item_id,'marketplace_url',t.marketplace_url,'title',t.title))
   from (select d.id, d.marketplace_item_id, d.marketplace_url, d.title
     from app.marketplace_purchase_drafts d
     where d.state = 'draft' and d.product_id is null and d.variant_checked_at is null
       and (d.marketplace = p_marketplace or (p_marketplace in ('ヤフフリ','PayPayフリマ') and d.marketplace in ('ヤフフリ','PayPayフリマ')))
       and d.account_label = p_account_label
       and d.first_seen_at > now() - interval '14 days'
       and nullif(btrim(d.marketplace_url),'') is not null
       and d.variant_attempts < 3
       and (d.variant_attempted_at is null or d.variant_attempted_at < now() - interval '1 hour')
       and ((select count(*) from app.purchase_text_variant_candidates(d.title)) >= 2
            or (d.model_no is null and not app.purchase_title_is_accessory(d.title)
                and (d.description_checked_at is not null or d.marketplace = 'ヤフオク')))
     order by d.variant_attempted_at nulls first, d.first_seen_at
     limit 5) t), '[]'::jsonb);
end $$;

-- 型番の比べ方：全角→半角・大文字・空白を除く。
create or replace function app.purchase_model_key(p_text text)
returns text language sql immutable set search_path = '' as $$
  select upper(regexp_replace(normalize(coalesce(p_text,''), NFKC), '[[:space:]]+', '', 'g'));
$$;

-- 写真で読んだ型番を入れる。入れた・決められなかった、のどちらでも variant_checked_at を入れ、二度と判定しない。
-- p_model が空なら「写真でも型番を読めず」。商品リストに無い型番・題名の型番と食い違う型番は入れない（理由だけ残す）。
create or replace function app.purchase_draft_model_apply(p_draft_id uuid, p_model text, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d record; m record; v_model text := app.purchase_model_key(p_model); v_title text; v_tok text; v_reason text; v_rows integer;
begin
  select * into d from app.marketplace_purchase_drafts where id = p_draft_id for update;
  if not found or d.state <> 'draft' or d.product_id is not null or d.model_no is not null or d.variant_checked_at is not null then return false; end if;
  if v_model = '' or v_model !~ '[0-9]' or v_model !~ '[A-Z]' or length(v_model) < 4 or length(v_model) > 30 then
    v_reason := coalesce(nullif(btrim(p_reason),''), '写真でも型番を読めず');
  else
    select * into m from app.purchase_text_product_match(v_model);
    if m.model_no is null or app.purchase_model_key(m.model_no) <> v_model then
      v_reason := '写真の型番 ' || v_model || ' は商品リストにないため未特定';
    else
      -- 題名に型番らしい文字（英字と数字を含み、ハイフンでつながる4文字以上）があれば、読んだ型番の頭と合うものだけ認める。
      v_title := upper(normalize(coalesce(d.title,''), NFKC));
      for v_tok in select (regexp_matches(v_title, '[A-Z0-9]+(?:-[A-Z0-9]+)+', 'g'))[1] loop
        if length(v_tok) >= 4 and v_tok ~ '[A-Z]' and v_tok ~ '[0-9]'
           and not (v_model like v_tok || '%' or v_tok like v_model || '%') then
          v_reason := '題名の型番（' || v_tok || '）と写真の型番 ' || v_model || ' が食い違うため未特定';
          exit;
        end if;
      end loop;
    end if;
  end if;
  if v_reason is not null then
    update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = left(v_reason, 120)
     where id = p_draft_id and state = 'draft' and product_id is null and model_no is null;
  else
    update app.marketplace_purchase_drafts set
      product_id = m.product_id, model_no = m.model_no, product_no = coalesce(product_no, m.product_no), asin = coalesce(asin, m.asin),
      planned_price = coalesce(planned_price, m.planned_price), planned_payout = coalesce(planned_payout, m.planned_payout),
      variant_checked_at = now(), variant_reason = left('写真の型番ラベルで判定：' || coalesce(nullif(btrim(p_reason),''), m.model_no), 120)
     where id = p_draft_id and state = 'draft' and product_id is null and model_no is null;
  end if;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

revoke all on function app.purchase_draft_variant_targets(text, text) from public, anon;
revoke all on function app.purchase_model_key(text) from public, anon;
revoke all on function app.purchase_draft_model_apply(uuid, text, text) from public, anon, authenticated;
grant execute on function app.purchase_draft_variant_targets(text, text) to authenticated;
grant execute on function app.purchase_model_key(text) to authenticated, service_role;
grant execute on function app.purchase_draft_model_apply(uuid, text, text) to service_role;
