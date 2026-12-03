// 2026-12-03：仕入れリストの商品がリモコンかどうかの判定を、実際の仕入れリストの商品名で確かめる。
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),assert=require('node:assert/strict');
const code=ts.transpileModule(fs.readFileSync(path.join('packages/shared/src/purchaseKind.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const mod={exports:{}};new Function('exports','module',code)(mod.exports,mod);
const {isRemoteControlPurchase:is}=mod.exports;
const remote=['純正 シャープ BDリモコン GB212PA 管理番号12','A163.SONY ソニー リモコン RMT-VR110J','SONY★ブルーレイリモコン★RMT-VR110J★',
 'SHARP AQUOS テレビ用リモコン GB213PA -4 N','SONY ブルーレイレコーダー リモコンRMT-VR501J','シャープ ＢＤリモコン ＧＢ３７２ＰＡ','ﾘﾓｺﾝ SHARP',
 'SONY ソニー ブルーレイディスクレコーダーリモコン RMT-VR110J','Panasonic パナソニック ブルーレイディスクレコーダーリモコン N2QAYB001056 電池カバー欠品',
 '汎用テレビリモコン for10-VW437-B401-20','【迅速発送】SHARP AQUOS BD 純正リモコン'];
for(const title of remote)assert.ok(is({title}),'リモコン：'+title);
const body=[['SONY BDZ-ZW1700 ブルーレイレコーダー HDD1TB 2番組同時録画 リモコン b-casカード 電源コード','BDZ-ZW1700'],
 ['SONY BDP-S1700 ブルーレイ/DVDプレーヤー 作動品 リモコン欠品',null],['SONY ブルーレイレコーダー リモコン付き',null],
 ['TOSHIBA ブルーレイディスクレコーダーDBR-W1007 17年 動作確認済み リモコンなし B-CASカドあります',null],
 ['Panasonic 全自動DIGA DMR-2CX200 B-CASカード 純正//リモコン なし本体のみです',null],['SHARP 2B-C10CW1 ブルーレイレコーダー',null],['シャープ AQUOS BDレコーダー☆2B-C20EW1☆リモコン付',null]];
for(const [title,model_no] of body)assert.ok(!is({title,model_no}),'本体：'+title);
assert.ok(!is({title:'SHARP リモコン',product_id:'b682a7f2-ba4e-4cf4-9295-651e96e46f52'}),'商品マスタがあれば本体');
assert.ok(!is({title:null}));
console.log('リモコンの判定：OK');
