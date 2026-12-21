import { caretAfterNumberFormat, cleanNumberInput, formatNumberInput, numberInputValue, toHalfWidth } from '../src/numberInput.ts';
const eq=(actual: unknown,expected: unknown)=>{ if(!Object.is(actual,expected))throw Error(`${String(actual)} != ${String(expected)}`); };
const money=(raw: string)=>formatNumberInput(cleanNumberInput(raw),true);
Deno.test('金額：カンマの有無・全角を同じ数にする',()=>{
  eq(money('12800'),'12,800'); eq(money('１２８００'),'12,800'); eq(money('12,800'),'12,800'); eq(money('１２，８００'),'12,800');
  eq(money(' 1 234 567 '),'1,234,567'); eq(money('1234567890'),'1,234,567,890'); eq(money(''),''); eq(money('abc'),''); eq(money('０'),'0'); eq(money('007'),'7');
  eq(cleanNumberInput('１２，８００'),'12800'); eq(numberInputValue(cleanNumberInput('１２，８００')),12800);
});
Deno.test('通番号・品番・数量はカンマを付けない',()=>{
  eq(formatNumberInput(cleanNumberInput('１８９４'),false),'1894'); eq(formatNumberInput(cleanNumberInput('12345'),false),'12345'); eq(formatNumberInput(cleanNumberInput('２０２０'),false),'2020');
});
Deno.test('マイナスは許す欄だけ・小数点は別の数にしない',()=>{
  eq(cleanNumberInput('-５'),'-5'); eq(cleanNumberInput('1-2'),'12'); eq(cleanNumberInput('12.5'),'12.5'); eq(numberInputValue(cleanNumberInput('１２．５')),12.5); eq(cleanNumberInput('－3',{negative:true}),'-3'); eq(cleanNumberInput('ー3',{negative:true}),'-3');
});
Deno.test('小数の欄は入力途中も残す',()=>{
  eq(cleanNumberInput('１．５',{decimal:true}),'1.5'); eq(cleanNumberInput('1.',{decimal:true}),'1.'); eq(numberInputValue('1.'),1); eq(cleanNumberInput('.5',{decimal:true}),'0.5');
  eq(cleanNumberInput('1.2.3',{decimal:true}),'1.23'); eq(cleanNumberInput('-0.5',{decimal:true,negative:true}),'-0.5'); eq(Number.isNaN(numberInputValue('-')),true); eq(Number.isNaN(numberInputValue('')),true);
  eq(formatNumberInput('-1234.5',true),'-1,234.5');
});
Deno.test('カンマを付け直してもカーソルは同じ数字の後ろ',()=>{
  eq(caretAfterNumberFormat('12800',5,'12,800'),6); eq(caretAfterNumberFormat('12800',2,'12,800'),2); eq(caretAfterNumberFormat('1,2800',3,'12,800'),2);
  eq(caretAfterNumberFormat('１２８００',3,'12,800'),4); eq(caretAfterNumberFormat('12800',0,'12,800'),0);
});
Deno.test('全角の英数字・記号を半角に',()=>{ eq(toHalfWidth('Ｂ０７ＹＹＤＷＴＨ１'),'B07YYDWTH1'); eq(toHalfWidth('２０２６／１２／２１'),'2026/12/21'); });
