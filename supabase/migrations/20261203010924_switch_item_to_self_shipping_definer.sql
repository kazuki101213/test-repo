-- service_role は app.items を直接更新できないため、作成者の権限で動かす（実行は service_role だけ）。
alter function app.switch_item_to_self_shipping(uuid,text,text,text) security definer;
