-- 2026-12-18 ユーザー指示：購入者から連絡が来たら、通知と一緒に返信文の下書きも付ける（Geminiで作る）。
-- Edge関数 amazon-buyer-message が新しい連絡を記録したあとに下書きを入れる。送信はしない（管理者がセラーセントラルで送る）。
alter table app.buyer_messages add column if not exists reply_draft text check (char_length(reply_draft) <= 2000);
alter table app.buyer_messages add column if not exists reply_draft_at timestamptz;

do $patch$ declare original text; patched text; begin
  original := pg_get_functiondef('app.read_resource_snapshot(text,jsonb,jsonb)'::regprocedure);
  patched := replace(original, $a$'received_at',m.received_at) d from app.buyer_messages m$a$,
    $a$'received_at',m.received_at,'reply_draft',m.reply_draft) d from app.buyer_messages m$a$);
  -- 目印がちょうど1か所で、置き換えたあとに reply_draft が入っていることを確かめる（Codex指摘）
  if (char_length(original) - char_length(replace(original, $a$'received_at',m.received_at) d from app.buyer_messages m$a$, ''))) / char_length($a$'received_at',m.received_at) d from app.buyer_messages m$a$) <> 1
     or patched = original or position($a$'reply_draft',m.reply_draft$a$ in patched) = 0 then
    raise exception 'Buyer message reply draft anchor missing';
  end if;
  execute patched;
end $patch$;
notify pgrst, 'reload schema';
