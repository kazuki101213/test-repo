-- 2026-12-06 本番のAmazonカテゴリで決まりに当てはまらなかった物（産業用の計測器・レシートプリンタ、PCソフト）の決まりを足す。
insert into app.amazon_mercari_category_rules(priority, path_like, mercari_category_ids, note) values
  (130, '産業・研究開発用品%', '{5597,117,7,4136,3888}', '計測器・テスター・業務用プリンタ'),
  (140, 'PCソフト%',           '{7,3888}',               'PCソフト')
on conflict (path_like) do nothing;
select app.apply_amazon_mercari_category_rules();
