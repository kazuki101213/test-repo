-- 「◯ヤフオク」の定型文で指示した商品は、Amazonのコンディションを「良い」にする（2026-12-20 ユーザー指示）。
-- 「×ヤフオク」は従来どおり「可」、「ヤフオク その他」は変えない。過去に指示した商品は書き換えない。
do $$
declare
  fn regprocedure := 'app.apply_malfunction_reply()'::regprocedure;
  def text := pg_get_functiondef(fn);
  before_text constant text := $t$then '可'::app.item_condition else condition end,$t$;
  after_text constant text := $t$then '可'::app.item_condition
    when new.task_kind in ('Panasonic◯ヤフオク','SONY◯ヤフオク','SHARP◯ヤフオク','TOSHIBA◯ヤフオク') then '良い'::app.item_condition
    else condition end,$t$;
begin
  if (length(def) - length(replace(def, before_text, ''))) <> length(before_text) then
    raise exception 'apply_malfunction_reply のコンディションの行が想定と違います';
  end if;
  execute replace(def, before_text, after_text);
end $$;
revoke all on function app.apply_malfunction_reply() from public, anon, authenticated;
