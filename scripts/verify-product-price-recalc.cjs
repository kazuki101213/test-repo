// 販売想定金額を変えたら、その時だけAmazonの手数料APIで振込想定金額・仕入れ目標金額を計算し直す（2026-11-22 ユーザー指定）。
const fs=require('node:fs'),assert=require('node:assert/strict');
const api=fs.readFileSync('apps/admin/src/api.ts','utf8');
const between=(a,b)=>api.slice(api.indexOf(a),api.indexOf(b));
const helper=between('export function ruleProfitRate','export async function updateProductField');
assert(helper.includes("functions.invoke<{ payout?: number }>('amazon-catalog-estimate'"),'Uses the Amazon fee estimate function');
assert(helper.includes("payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17"),'Same rule profit rates as the catalog extension (2026-12-04: over 50,000 yen low turnover is 20%)');
assert(helper.includes('profitRate ?? ruleProfitRate(payout, turnover)'),'An entered profit rate wins over the rule');
const ext=fs.readFileSync('tools/amazon-catalog-extension/catalog.js','utf8');
assert(ext.includes("payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17")&&ext.includes('profitRate ?? '),'Extension uses the same rule and entered rate');
const field=between('export async function updateProductField','export async function updateProductDetails');
assert(field.includes("field === 'target_profit_rate' && product.payout_estimate !== null"),'Changing the profit rate recalculates the target');
assert(field.includes("field === 'list_price'")&&field.includes('parsed !== product.list_price')&&field.includes('amazonProductAmounts(product.asin, parsed, product.target_profit_rate'),'Inline price edit calls the API only when the price changes');
assert(!field.includes('estimateProductAmounts'),'Genre-rate estimate is no longer used');
const details=between('export async function updateProductDetails','export async function createProduct');
assert(details.includes('amazonProductAmounts(asin, listPrice, profitRate, input.turnover || null)')&&details.includes('payout === (product.payout_estimate ?? null)'),'Full edit uses the API unless amounts were edited by hand');
assert(details.includes('payout = amounts.payout_estimate;')&&details.includes('if (!targetEdited) targetCost = amounts.target_cost;'),'A hand-entered target never leaves the old payout behind a new price');
// 2026-11-26：販売想定金額だけを変えて振込想定金額が古いまま残る保存はDBが断り、毎日APIと照合して直す。
const migration=fs.readFileSync('supabase/migrations/20261126090000_payout_follows_price.sql','utf8');
assert(migration.includes('new.list_price is distinct from old.list_price')&&migration.includes('new.payout_estimate is not distinct from old.payout_estimate'),'DB rejects a price change that keeps the old payout');
assert(migration.includes('before update of list_price on app.products')&&migration.includes('before update of list_price on app.product_options'),'Guard covers products and their options');
// 2026-11-26 ユーザー指示：APIは登録時・販売想定金額の変更時だけ。毎日の照合はやめた。
assert(fs.readFileSync('supabase/migrations/20261126100000_stop_payout_daily_check.sql','utf8').includes("cron.unschedule('product-payout-daily-check')"),'No scheduled fee API checks');
const fn=fs.readFileSync('supabase/functions/amazon-catalog-estimate/index.ts','utf8');
assert(fn.includes("verify_amazon_cron_token")&&fn.includes('payoutCorrection(row, payout)')&&fn.includes("apply_payout_correction"),'Daily check verifies the cron token and applies the profit rule');
assert(fn.includes("payout <= 10000 ? 23 : payout <= 50000 ? 20 : turnover === '低' ? 20 : 17"),'Daily check uses the same profit rule');
const create=api.slice(api.indexOf('export async function createProduct'));
assert(create.slice(0,create.indexOf('\n}\n')).includes('amazonProductAmounts(asin, listPrice, profitRate, input.turnover || null)'),'Admin registration uses the API');
// targetCostFor：仕入れ目標 ＝ 振込想定 − 販売想定 × 利益率（利益率は販売価格に対する割合。2026-11-29 ユーザー指定）
assert(helper.includes('payout - Math.round(price * rate / 100)'),'Profit rate is a share of the selling price');
const t=(price,p,r=null,tv=null)=>Math.max(0,p-Math.round(price*(r??(p<=10000?23:p<=50000?20:tv==='低'?20:17))/100));
assert.equal(t(25000,20000,15),16250);
assert.equal(t(26980,23539),18143);
assert.deepEqual([t(12000,10000),t(12000,10001),t(60000,50000),t(60000,50001)],[7240,7601,38000,39801]);
assert.deepEqual([t(60000,50001,null,'低'),t(60000,50001,null,'中'),t(60000,50001,null,'高'),t(60000,50000,null,'低')],[38001,39801,39801,38000]);
// DB も同じ決まり（回転を変えたときの計算し直し・毎日の照合と価格巡回へ回転を渡す）。
const rule=fs.readFileSync('supabase/migrations/20261205100000_profit_rule_low_turnover.sql','utf8');
assert(rule.includes("when p_payout <= 10000 then 23 when p_payout <= 50000 then 20")&&rule.includes("when p_turnover = '低' then 20 else 17"),'DB rule matches');
assert(rule.includes('before update of turnover on app.products')&&rule.includes('before update of turnover on app.product_options'),'Turnover change recalculates the rule target');
console.log('PASS: price change recalculates payout/target with the Amazon fee API only when the price changes');
