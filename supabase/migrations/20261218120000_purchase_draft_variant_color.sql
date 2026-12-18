-- 2026-12-18 ユーザー指示「石島の商品リストも参照するようにして」「写真でも判断して」：
-- 仕入れリストの型番が商品リストの複数の行（色違い・種類違い）に当たり、金額も違うと「未特定」になっていた
-- （例：石嶋さんのリストの NW-S313 は 黒・青・ピンクの3行。題名「SONY ウォークマン NW-S313 ブルー」が未特定）。
-- 1) 題名に書かれた色が、候補の1行だけに合えば、その行に決める（DB・取り込みのとき）。
-- 2) 決まらないものは、拡張機能が商品ページの写真と説明文を Gemini に見せて候補から選ぶ（Edge関数 purchase-draft-remote の variant）。
--    Gemini の答えは、題名の色と食い違っていないか DB で確かめてから入れる。分からなければ未特定のまま。
-- 商品リストは持ち主（長部・石嶋さん）を区別せずに全部見る（これまでと同じ）。

alter table app.marketplace_purchase_drafts
  add column if not exists variant_attempts smallint not null default 0,
  add column if not exists variant_attempted_at timestamptz,
  add column if not exists variant_checked_at timestamptz,
  add column if not exists variant_reason text;
comment on column app.marketplace_purchase_drafts.variant_reason is '色違い・種類違いの候補から選んだ根拠（題名の色／写真で判定）。選べなかったときは理由。';

-- 文の中の色を、決まった名前（black・blue など）に直して返す。
-- 「ブルーレイ」の「ブルー」は色ではないので先に除く。漢字1文字の色（黒・白・青…）は、前後が区切り（空白・記号・端）か「色」が続くときだけ数える（「黒ずみ」「面白い」「料金」を拾わない）。
-- p_label=true は商品リストの行の文字（メーカー・色・種類の欄）。「SONY ピ 本体」のような略記「ピ」もピンクとして読む。「文字黒」のような文字の色は読まない。
create or replace function app.text_color_keys(p_text text, p_label boolean default false)
returns text[] language plpgsql immutable set search_path = '' as $$
declare
  v text := lower(normalize(coalesce(p_text,''), NFKC));
  out text[] := '{}';
  w record;
  b text := '(^|[[:space:]/・、,，。()（）【】「」『』\[\]_|:：;；+＋&-])';
  e text := '($|[[:space:]/・、,，。()（）【】「」『』\[\]_|:：;；+＋&-])';
begin
  v := regexp_replace(v, 'ブルーレイ|ブルーray|blu-?ray', ' ', 'g');
  for w in select * from (values
    ('black','ブラック|\mblack\M'), ('white','ホワイト|\mwhite\M'), ('blue','ブルー|\mblue\M'), ('navy','ネイビー|\mnavy\M'),
    ('pink','ピンク|\mpink\M'), ('green','グリーン|\mgreen\M'), ('yellow','イエロー|\myellow\M'), ('beige','ベージュ|\mbeige\M'),
    ('gray','グレー|グレイ|\mgr[ae]y\M'), ('red','レッド|\mred\M'), ('silver','シルバー|\msilver\M'), ('gold','ゴールド|\mgold\M'),
    ('brown','ブラウン|\mbrown\M'), ('purple','パープル|バイオレット|\mpurple\M'), ('orange','オレンジ|\morange\M')) t(k, re)
  loop
    -- Codex指摘（12/18）：カタカナの色は、後ろにカタカナが続く語（ブルーライト・ブラックフライデー・グレード・ホワイトボード）を拾わない。
    -- 題名では前にカタカナが付く語（ライトブルー・ミストグレー）も拾わない（どの色の行か決めきれないので未特定のまま）。商品リストの行の文字では前に付いてもよい。
    if v ~ ('(' || w.re || ')') and v ~ ((case when p_label then '' else '(^|[^ァ-ヴー])' end) || '(' || w.re || ')([^ァ-ヴー]|$)') then out := out || w.k; end if;
  end loop;
  for w in select * from (values ('black','黒'),('white','白'),('blue','青'),('red','赤'),('green','緑'),('yellow','黄'),('brown','茶'),('purple','紫'),('silver','銀'),('gold','金'),('gray','灰')) t(k, c)
  loop
    -- 漢字の色は、前後が区切りのときだけ（「黄色」「黒色」のように「色」が付いてもよい）。「青色LED」「黒ずみ」は拾わない。
    if v ~ (b || w.c || '色?' || e) then out := out || w.k; end if;
  end loop;
  if p_label and v ~ (b || 'ピ' || e) then out := out || 'pink'::text; end if;
  return (select coalesce(array_agg(distinct x order by x), '{}') from unnest(out) x);
end $$;

-- 型番が題名に当たった商品リストの行のうち、いちばん長い型番に当たった行（purchase_text_product_match と同じ選び方）。
-- 候補が2行以上で、型番が全部同じときだけ返す（別の型番どうしの取り違えを防ぐ）。
create or replace function app.purchase_text_variant_candidates(p_text text)
returns table(product_id uuid, model_no text, product_no integer, asin character, planned_price bigint, planned_payout bigint, label text, color_keys text[])
language plpgsql stable set search_path = '' as $$
declare v_text text := lower(normalize(coalesce(p_text,''), NFKC)); v_len integer; v_try integer := 0; v_models integer;
begin
  if btrim(v_text) = '' then return; end if;
  loop
    select max(length(k)) into v_len from (
      select lower(normalize(btrim(p.model_no), NFKC)) k from app.products p
      where p.is_active and nullif(btrim(p.model_no),'') is not null) m
    where position(k in v_text) > 0;
    exit when v_len is not null or v_try > 0;
    v_try := v_try + 1;
    v_text := regexp_replace(v_text, '((?:^|[^a-z0-9])[a-z0-9]+-[a-z]+)[[:space:]]+([0-9])', '\1\2', 'g');
  end loop;
  if v_len is null then return; end if;
  select count(distinct lower(normalize(btrim(p.model_no), NFKC))) into v_models from app.products p
   where p.is_active and nullif(btrim(p.model_no),'') is not null
     and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0;
  if v_models <> 1 then return; end if;
  return query
    select p.id, btrim(p.model_no), p.product_no, p.asin, p.list_price, p.payout_estimate,
           concat_ws(' ', nullif(btrim(p.maker),''), nullif(btrim(p.color),''), nullif(btrim(p.variant_label),'')),
           app.text_color_keys(concat_ws(' ', p.maker, p.color, p.variant_label), true)
      from app.products p
     where p.is_active and nullif(btrim(p.model_no),'') is not null
       and length(lower(normalize(btrim(p.model_no), NFKC))) = v_len and position(lower(normalize(btrim(p.model_no), NFKC)) in v_text) > 0
       and (select count(*) from app.products q where q.is_active and lower(normalize(btrim(q.model_no), NFKC)) = lower(normalize(btrim(p.model_no), NFKC))) > 1
     order by p.product_no nulls last, p.id;
end $$;

-- 題名の色で候補から1行を選ぶ。選べたらその行の id。
-- 題名の色に合う行がちょうど1行で、題名に出てくる色が全部その行の色であるときだけ（「ブラック／ブルー」のように2色書いてあれば選ばない）。
create or replace function app.purchase_variant_by_title_color(p_title text)
returns uuid language sql stable set search_path = '' as $$
  with t as (select app.text_color_keys(p_title) k),
  c as (select * from app.purchase_text_variant_candidates(p_title)),
  hit as (select c.product_id, c.color_keys from c, t where cardinality(t.k) > 0 and c.color_keys && t.k)
  select h.product_id from hit h, t
   where (select count(*) from c) >= 2 and (select count(*) from hit) = 1 and t.k <@ h.color_keys;
$$;

-- 仕入れリストの型番さがし（題名→説明文）に、題名の色で選ぶ段を足す。
create or replace function app.purchase_draft_product_match(p_title text, p_description text, OUT product_id uuid, OUT model_no text, OUT product_no integer, OUT asin character, OUT planned_price bigint, OUT planned_payout bigint)
 RETURNS record LANGUAGE plpgsql STABLE SET search_path TO '' AS $function$
declare v_labeled text; v_pick uuid;
begin
  select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(p_title) m;
  -- 2026-12-18：同じ型番の色違いで決まらないときは、題名の色で選ぶ。
  if product_id is null then
    v_pick := app.purchase_variant_by_title_color(p_title);
    if v_pick is not null then
      select p.id, btrim(p.model_no), p.product_no, p.asin, p.list_price, p.payout_estimate
        into product_id, model_no, product_no, asin, planned_price, planned_payout
        from app.products p where p.id = v_pick;
      return;
    end if;
  end if;
  if model_no is null and not app.purchase_title_is_accessory(p_title) and nullif(btrim(coalesce(p_description,'')),'') is not null then
    select string_agg(line, E'\n') into v_labeled
      from regexp_split_to_table(normalize(p_description, NFKC), E'\n') line
      where line ~ '(型番|品番|型式)';
    if v_labeled is not null and app.purchase_text_single_model(v_labeled) then
      select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(v_labeled) m;
    elsif v_labeled is null and app.purchase_text_single_model(p_description) then
      select m.* into product_id, model_no, product_no, asin, planned_price, planned_payout from app.purchase_text_product_match(p_description) m;
    end if;
  end if;
end $function$;

-- 写真で選ぶ候補（Edge関数がサービスロールで読む）。商品がまだ決まっていない仕入れリストの行だけ。
create or replace function app.purchase_draft_variant_candidates(p_draft_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.product_id, 'label', c.label, 'model_no', c.model_no) order by c.product_no nulls last, c.product_id), '[]'::jsonb)
    from app.marketplace_purchase_drafts d
    cross join lateral app.purchase_text_variant_candidates(d.title) c
   where d.id = p_draft_id and d.state = 'draft' and d.product_id is null
     and (select count(*) from app.purchase_text_variant_candidates(d.title)) >= 2;
$$;

-- 拡張機能が写真で判定する仕入れリストの行（1アカウント最大5件、1件につき3回まで・1時間あける）。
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
       and (select count(*) from app.purchase_text_variant_candidates(d.title)) >= 2
     order by d.variant_attempted_at nulls first, d.first_seen_at
     limit 5) t), '[]'::jsonb);
end $$;

create or replace function app.purchase_draft_variant_attempt(p_draft_id uuid)
returns void language sql security definer set search_path = '' as $$
  update app.marketplace_purchase_drafts
     set variant_attempts = variant_attempts + 1, variant_attempted_at = now(),
         -- Codex指摘（12/18）：判定に失敗して3回で止まったとき、理由が画面に残るように先に書いておく（成功・判定できずのときは上書きする）。
         variant_reason = '写真の判定に失敗（' || (variant_attempts + 1) || '回目' || case when variant_attempts + 1 >= 3 then '、自動の判定は終了' else '' end || '）'
   where id = p_draft_id and state = 'draft' and product_id is null and variant_checked_at is null;
$$;

-- Gemini の答えを入れる。候補の中の行で、題名に色が書いてあればその色と食い違わないときだけ入れる。
-- p_product_id が null は「選べなかった」（理由だけ残し、もう判定しない）。入れた・残したら true。
create or replace function app.purchase_draft_variant_apply(p_draft_id uuid, p_product_id uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d record; c record; v_title_keys text[]; v_rows integer;
begin
  select * into d from app.marketplace_purchase_drafts where id = p_draft_id for update;
  if not found or d.state <> 'draft' or d.product_id is not null or d.variant_checked_at is not null then return false; end if;
  if p_product_id is not null then
    select * into c from app.purchase_text_variant_candidates(d.title) x where x.product_id = p_product_id;
    if not found or (select count(*) from app.purchase_text_variant_candidates(d.title)) < 2 then
      raise exception '候補にない商品です';
    end if;
    v_title_keys := app.text_color_keys(d.title);
    if cardinality(v_title_keys) > 0 and not (v_title_keys <@ c.color_keys) then
      update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = '題名の色と写真の判定が食い違うため未特定'
       where id = p_draft_id;
      return true;
    end if;
    update app.marketplace_purchase_drafts set
      product_id = c.product_id, model_no = c.model_no, product_no = coalesce(product_no, c.product_no), asin = coalesce(asin, c.asin),
      planned_price = coalesce(planned_price, c.planned_price), planned_payout = coalesce(planned_payout, c.planned_payout),
      variant_checked_at = now(), variant_reason = left(coalesce(nullif(btrim(p_reason),''), '写真で判定'), 120)
     where id = p_draft_id and state = 'draft' and product_id is null;
  else
    update app.marketplace_purchase_drafts set variant_checked_at = now(), variant_reason = left(coalesce(nullif(btrim(p_reason),''), '写真でも判定できず'), 120)
     where id = p_draft_id and state = 'draft' and product_id is null;
  end if;
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

revoke all on function app.text_color_keys(text, boolean) from public, anon;
revoke all on function app.purchase_text_variant_candidates(text) from public, anon;
revoke all on function app.purchase_variant_by_title_color(text) from public, anon;
revoke all on function app.purchase_draft_variant_candidates(uuid) from public, anon, authenticated;
revoke all on function app.purchase_draft_variant_targets(text, text) from public, anon;
revoke all on function app.purchase_draft_variant_attempt(uuid) from public, anon, authenticated;
revoke all on function app.purchase_draft_variant_apply(uuid, uuid, text) from public, anon, authenticated;
grant execute on function app.text_color_keys(text, boolean) to authenticated, service_role;
grant execute on function app.purchase_text_variant_candidates(text) to authenticated, service_role;
grant execute on function app.purchase_variant_by_title_color(text) to authenticated, service_role;
grant execute on function app.purchase_draft_variant_candidates(uuid) to service_role;
grant execute on function app.purchase_draft_variant_targets(text, text) to authenticated;
grant execute on function app.purchase_draft_variant_attempt(uuid) to service_role;
grant execute on function app.purchase_draft_variant_apply(uuid, uuid, text) to service_role;

-- 今ある未特定の行も、題名の色で決め直す。
select app.rematch_unidentified_purchase_drafts();
