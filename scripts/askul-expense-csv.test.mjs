import assert from 'node:assert/strict';
import test from 'node:test';
import { assignAskulStaff, findAskulDeliveryAssignee, findAskulOrderer, parseAskulExpenseCsv, parseAskulExpenseReport, shortAskulName } from '../packages/shared/src/askulCsv.ts';

const headers = '注文先サプライヤ名,出荷日,出荷オーダーNo,出荷オーダー行No,注文時商品名,出荷数量,小計金額（税込）,値引額（税込）,税率,経費区分';
const purchase = `アスクル,2026/11/10,'74439335,'1,"梱包材, ""透明""",1,"1,020",100,0.1,1`;
const fee = `アスクル,2026/11/10,'74439335,'2,送料,1,220,0,0.1,3`;
const refund = `アスクル,2026/11/10,'R74439335,'1,返品,-1,-1020,-100,0.1,1`;
const parse = rows => parseAskulExpenseCsv(new TextEncoder().encode([headers, ...rows, ''].join('\r\n')).buffer);

test('preserves ASKUL subtotals, distinct fees and signed returns across repeat downloads', async () => {
  const rows = await parse([purchase, fee, refund]);
  assert.deepEqual(rows.map(row => row.amount), [1020, 220, -1020]);
  assert.deepEqual(rows.map(row => row.askul_quantity), [1, null, -1]);
  assert.deepEqual(rows.map(row => row.askul_item), ['梱包材, "透明"', null, '返品']);
  assert.equal(rows[0].name, '梱包材, "透明"');
  assert.equal(rows[0].incurred_on, '2026-11-10');
  assert.equal(rows[0].category, '変動費');
  assert.equal(new Set(rows.map(row => row.id)).size, 3);
  const reordered = await parse([refund, purchase, fee]);
  assert.deepEqual(reordered.map(row => row.id), [rows[2].id, rows[0].id, rows[1].id]);
});

test('fails the whole CSV before import for duplicate source rows or an invalid date', async () => {
  await assert.rejects(parse([purchase, purchase]), /重複/);
  await assert.rejects(parse([fee.replace('11/10', '11/31')]), /出荷日/);
});

test('uses all three address columns for an unambiguous match without adding the address to the expense', async () => {
  const addressColumns = '注文時お届け先住所1,注文時お届け先住所2,注文時お届け先住所3';
  const bytes = new TextEncoder().encode(headers + ',' + addressColumns + '\r\n'
    + purchase + ",東京都千代田区,'丸の内１丁目２番３号,見本ビル\r\n").buffer;
  const report = await parseAskulExpenseReport(bytes);
  const address = report.deliveryAddresses[0];
  const profile = { staff_id: 'staff-a', address: '〒100-0000 東京都千代田区丸の内1-2-3 見本ビル' };
  assert.equal(findAskulDeliveryAssignee(address, [profile]), 'staff-a');
  assert.equal(findAskulDeliveryAssignee(address, [profile, { ...profile, staff_id: 'staff-b' }]), null);
  assert.equal(findAskulDeliveryAssignee(address, [{ ...profile, address: '東京都千代田区丸の内1-2-3 別ビル' }]), null);
  assert.equal(report.rows[0].staff_id, null);
  assert.equal(report.rows[0].id, (await parse([purchase]))[0].id);
  assert.ok(!JSON.stringify(report.rows).includes('千代田区'));
  await assert.rejects(parseAskulExpenseReport(new TextEncoder().encode(headers + ',注文時お届け先住所1\n' + purchase + ',東京都').buffer), /住所1・2・3/);
});

test('shortens long ASKUL product names the way the user decided (2026-11-12)', async () => {
  assert.equal(shortAskulName('現場のチカラ 軽梱包用OPPテープ 0.05mm厚 幅48mm×長さ50m アスクル 1セット（10巻入） オリジナル', 1), 'OPPテープ10巻');
  assert.equal(shortAskulName('ウェットティッシュ　ノンアルコール　シルコット純水99%　ピュアウォーター　詰め替え　（58枚入）ユニ・チャーム', 5), 'ウェットティッシュ（5個）');
  assert.equal(shortAskulName('「現場のチカラ」 プチプチ ライトプチ（R） 幅600mm×42m巻　半透明　1巻　プチプチ オリジナル', 1), 'プチプチ 600mm×42m');
  assert.equal(shortAskulName('「現場のチカラ」 プチプチ ライトプチ（R） 幅600mm×42m巻　半透明　1巻　プチプチ オリジナル', 2), 'プチプチ 600mm×42m×2');
  assert.equal(shortAskulName('「現場のチカラ」 巻きダンボール 幅1000mm×長さ25m巻 T2 1×25 1袋（1巻入） タナックス  オリジナル', 1), '巻きダンボール 1000mm×25m');
  assert.equal(shortAskulName('梱包材, "透明"', 1), '梱包材, "透明"');
  const header = '注文先サプライヤ名,出荷日,出荷オーダーNo,出荷オーダー行No,注文時商品名,出荷数量,小計金額（税込）,値引額（税込）,税率,経費区分';
  const [row] = await parseAskulExpenseCsv(new TextEncoder().encode([header, `アスクル,2026/11/16,'75298843,'1,ウェットティッシュ　ノンアルコール　（58枚入）ユニ・チャーム,5,"1,030",0,0.1,1`, ''].join('\r\n')).buffer);
  assert.equal(row.name, 'ウェットティッシュ（5個）');
  assert.equal(row.askul_item, 'ウェットティッシュ　ノンアルコール　（58枚入）ユニ・チャーム');
});

const staff = [{ id: 'a', code: 'AA', name: '見本一郎' }, { id: 'd', code: 'DD', name: '見本花子' }, { id: 'm', code: 'MM', name: '株式会社見本' }];

test('finds the orderer by staff code or name and rejects unknown or conflicting values', () => {
  assert.equal(findAskulOrderer(['DD', '見本花子'], staff), 'd');
  assert.equal(findAskulOrderer(['ＤＤ', ''], staff), 'd');
  assert.equal(findAskulOrderer(["'MM", '株式会社　見本'], staff), 'm');
  assert.equal(findAskulOrderer(['', '見本 花子'], staff), 'd');
  assert.equal(findAskulOrderer(['DD', '見本一郎'], staff), null);
  assert.equal(findAskulOrderer(['ZZ', '見本花子'], staff), null);
  assert.equal(findAskulOrderer(['ZZ', '知らない人'], staff), null);
  assert.equal(findAskulOrderer(['', ''], staff), null);
});

test('uses the orderer before the delivery address and falls back to the address only without an orderer', async () => {
  const address = '注文時お届け先住所1,注文時お届け先住所2,注文時お届け先住所3';
  const row = (order, line, name, orderer) => `アスクル,2026/12/20,'${order},'${line},${name},1,"1,020",0,0.1,1,東京都千代田区,丸の内1-2-3,,${orderer}`;
  const report = await parseAskulExpenseReport(new TextEncoder().encode([headers + ',' + address + ',注文者,注文者内容',
    row('100', 1, '花子の注文', 'DD,見本花子'), row('100', 2, '送料', ','),
    row('200', 1, '昔の注文', ','),
    row('300', 1, '知らない人', 'ZZ,退職者'),
    row('400', 1, '混在1', 'AA,見本一郎'), row('400', 2, '混在2', 'DD,見本花子'), row('400', 3, '送料', ','), ''].join('\r\n')).buffer);
  const profiles = [{ staff_id: 'a', address: '東京都千代田区丸の内1-2-3' }];
  assert.deepEqual(assignAskulStaff(report, staff, profiles).map(item => item.staff_id), ['d', 'd', 'a', null, 'a', 'd', 'a']);
  assert.equal(report.rows[0].id, (await parse([`アスクル,2026/12/20,'100,'1,花子の注文,1,"1,020",0,0.1,1`]))[0].id);
  const old = await parseAskulExpenseReport(new TextEncoder().encode(headers + '\r\n' + purchase).buffer);
  assert.equal(old.orderers, null);
  assert.deepEqual(assignAskulStaff(old, staff, profiles).map(item => item.staff_id), [null]);
});

test('番地の前の甲・乙は片方にだけあるときだけ同じ住所とみなす', () => {
  const a = { staff_id: 'a', address: '東京都見本市西町甲12-1' };
  const b = { staff_id: 'b', address: '東京都見本市西町乙12-1' };
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町12-1', [a]), 'a');
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町甲12-1', [{ ...a, address: '東京都見本市西町12-1' }]), 'a');
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町乙12-1', [a]), null);
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町甲12-1', [a, b]), 'a');
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町12-1', [a, b]), null);
  assert.equal(findAskulDeliveryAssignee('東京都見本市西町12-10', [a]), null);
});
