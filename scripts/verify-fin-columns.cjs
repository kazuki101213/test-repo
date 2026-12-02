// 2026-12-02：app.items の保存した自動計算の列（fin_serial_key・fin_family_key・fin_is_sale_item）は
// app.product_serial / app.financial_product_serial / app.is_standalone_accessory_serial で計算している。
// 20261202140000 より後のマイグレーションでこれらの関数を作り直すときは、同じファイルで3つの列を
// drop column → add column ... generated always で作り直すこと（古い値が残らないように。コメントだけでは通らない）。
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const dir = 'supabase/migrations';
const base = '20261202140000';
const columns = ['fin_serial_key', 'fin_family_key', 'fin_is_sale_item'];
const pattern = /create\s+(or\s+replace\s+)?function\s+app\.(product_serial|financial_product_serial|is_standalone_accessory_serial)\s*\(/i;
const problems = [];
for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) {
  if (name.slice(0, 14) <= base) continue;
  const code = fs.readFileSync(path.join(dir, name), 'utf8').replace(/--[^\n]*/g, '');
  if (!pattern.test(code)) continue;
  const rebuilt = columns.every((column) =>
    new RegExp(String.raw`drop\s+column\s+(if\s+exists\s+)?` + column, 'i').test(code)
    && new RegExp(String.raw`add\s+column\s+(if\s+not\s+exists\s+)?` + column + String.raw`\s+\w+\s+generated\s+always`, 'i').test(code));
  if (!rebuilt) problems.push(name);
}
assert.deepStrictEqual(problems, [], '商品番号の関数を変えたマイグレーションで、app.items の fin_ 列を作り直していません：' + problems.join(', '));
const migration = fs.readFileSync(path.join(dir, base + '_faster_financial_reads.sql'), 'utf8');
for (const column of columns) {
  assert.match(migration, new RegExp(String.raw`add\s+column\s+if\s+not\s+exists\s+` + column + String.raw`\s+\w+\s+generated\s+always`, 'i'), column + ' を作る');
}
assert.match(migration, /-'fin_serial_key'-'fin_family_key'-'fin_is_sale_item'=to_jsonb\(old\)/, 'SKU末尾の判定で新しい列を比べない');
console.log('fin columns OK');
