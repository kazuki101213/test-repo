-- 2026-12-12：動作不良の原因を◯×で決めるルール。
do $$begin
 if app.malfunction_cause_rule(E'◯×当てはまる方。詳しく文章で。\n地上波受信◯\n地上波録画◯\nディスク開閉◯\nBD再生◯\nDVD再生◯\n初期化◯\nリモコン操作×\nリモコン全ボタン発光×\nボタンがききません。') is distinct from 'remote' then raise exception 'remote rule';end if;
 if app.malfunction_cause_rule(E'◯×当てはまる方。\nディスク開閉×\n起動はするが電源が落ちる') is distinct from 'body' then raise exception 'body rule';end if;
 if app.malfunction_cause_rule(E'地上波受信×\n地上波録画×\nディスク開閉×\nBD再生×\nDVD再生×\n初期化×\nリモコン操作×\nリモコン発光◯\n電源が入りません。') is distinct from 'body' then raise exception 'power rule';end if;
 if app.malfunction_cause_rule(E'地上波受信◯\nBD再生×\nリモコン操作×\nリモコン発光×') is distinct from 'both' then raise exception 'both rule';end if;
 if app.malfunction_cause_rule(E'地上波受信◯\n地上波録画：操作不可\n初期化：操作不可\nリモコン操作×\nリモコン発光×（端子腐食）') is not null then raise exception 'unsure must go to Gemini';end if;
 if app.malfunction_cause_rule('電源が入りません') is not null then raise exception 'free text must go to Gemini';end if;

 if app.malfunction_cause_rule(E'地上波受信◯\nBD再生◯\nリモコン操作×\nリモコン（全ボタン）発光×') is distinct from 'remote' then raise exception 'full-width parentheses';end if;
 if app.malfunction_cause_rule(E'リモコン操作×\nリモコン発光×') is not null then raise exception 'remote-only checklist must go to Gemini';end if;
 if app.item_malfunction_cause(jsonb_populate_record(null::app.items, jsonb_build_object('id',gen_random_uuid(),'malfunction_reported_at',now(),'malfunction_comment','電源が入りません'))) is distinct from 'pending' then raise exception 'unjudged must be pending';end if;
 if app.item_malfunction_cause(jsonb_populate_record(null::app.items, jsonb_build_object('id',gen_random_uuid(),'malfunction_comment','x'))) is not null then raise exception 'no report must be null';end if;
end$$;
