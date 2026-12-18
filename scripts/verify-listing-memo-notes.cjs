// 2026-12-18 仕入担当者からのコメントを説明文に入れる（listingMemoNotes.ts・useListingMemoNotes.ts）
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
function load(file,imports={},context={}){const c={exports:{},require:id=>imports[id]??{},...context};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,c);return c.exports;}
const notes=load('apps/delivery/src/listingMemoNotes.ts');
const description=load('apps/delivery/src/description.ts',{'./descriptionTemplates':load('apps/delivery/src/descriptionTemplates.ts')});
const body=(target,product='小物')=>{const text=description.buildDescription({product,condition:target==='amazon'?'非常に良い':'やや傷や汚れあり',accessories:'本体',year:'',target,inspected:true,salesChannel:target==='mercari'?'メルカリ':target==='yahoo-auction'?'ヤフオク':'FBA',sku:'2669-test'});return target==='amazon'?text:text.split('\n説明文\n')[1];};
const line=['イヤホンは付属しません。'];

// メルカリ：「1枚目に写っているもののみです。」の前に、空行をはさんで入る
const mercari=notes.insertMemoNotes(body('mercari'),'mercari',line);
assert(mercari.includes('イヤホンは付属しません。\n\n1枚目に写っているもののみです。'),mercari);
assert.equal(notes.insertMemoNotes(mercari,'mercari',line),mercari,'同じ文は2回入れない');
assert(notes.hasMemoNotes(mercari,line));
// コメントを書き直したら、前の文は外して新しい文を入れる（空行も残さない）
const rewritten=notes.insertMemoNotes(mercari,'mercari',['リモコンは動作未確認です。'],line);
assert(!rewritten.includes('イヤホン'));assert(rewritten.includes('リモコンは動作未確認です。\n\n1枚目に写っているもののみです。'));
assert.equal(notes.insertMemoNotes(rewritten,'mercari',[],['リモコンは動作未確認です。']),body('mercari'),'文が無くなれば元の説明文に戻る');

// ヤフオク：「素人保管ですので」の前
const yahoo=notes.insertMemoNotes(body('yahoo-auction'),'yahoo-auction',line);
assert(yahoo.includes('イヤホンは付属しません。\n素人保管ですので'),yahoo);
assert.equal(notes.insertMemoNotes(yahoo,'yahoo-auction',[],line),body('yahoo-auction'));

// Amazon：《商品状態》の次の行に「●」で
const amazon=notes.insertMemoNotes(body('amazon','ブルーレイレコーダー'),'amazon',line);
assert(/《商品状態》\n●イヤホンは付属しません。/.test(amazon),amazon);
assert.equal(notes.insertMemoNotes(amazon,'amazon',line),amazon);
assert(notes.hasMemoNotes(amazon,line),'●付きでも入っているとみる');

// 目印が無い手入力の説明文：最後に足す
assert.equal(notes.insertMemoNotes('手入力の本文\n','mercari',line),'手入力の本文\n\nイヤホンは付属しません。');
assert.equal(notes.insertMemoNotes('手入力の本文','yahoo-auction',line),'手入力の本文\nイヤホンは付属しません。');
assert.equal(notes.insertMemoNotes('手入力の本文','amazon',line),'手入力の本文\n●イヤホンは付属しません。');

// 画面のつなぎ：自動で1回入れる。消したら入れ直さない。再生成・「コメントを反映」で入れ直す。コメントが無ければ呼ばない。
async function hooks(){
 let state=[],index=0,effects=[],apiCalls=0,resolve,applied=[];
 const react={useRef(value){const i=index++;state[i]??={current:value};return state[i];},useState(value){const i=index++;if(!(i in state))state[i]=value;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v;}];},useEffect(fn,deps){const i=index++;if(!state[i]||deps.some((v,n)=>v!==state[i].deps[n])){state[i]?.cleanup?.();state[i]={deps};effects.push(()=>state[i].cleanup=fn());}}};
 const {useListingMemoNotes}=load('apps/delivery/src/useListingMemoNotes.ts',{'react':react,'./api':{generateListingMemoNotes:async()=>{apiCalls++;return await new Promise(r=>resolve=r);}},'./listingMemoNotes':notes});
 const input={itemId:'item',target:'mercari',category:'小物',memo:'',body:body('mercari'),disabled:false,apply:v=>{applied.push(v);input.body=v;}};
 let hook;function render(){index=0;hook=useListingMemoNotes(input);effects.splice(0).forEach(fn=>fn());return hook;}
 const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
 render();assert.equal(apiCalls,0,'コメントが無ければGeminiを呼ばない');
 input.memo='説明文にイヤホンがついていないことを記載お願いします。';render();assert.equal(apiCalls,1);
 resolve({lines:line,previous:[]});await flush();render();render();
 assert.equal(applied.length,1);assert(input.body.includes('イヤホンは付属しません。'));
 render();assert.equal(applied.length,1,'入ったあとは何度描いても足さない');
 input.body=body('mercari')+' 手で直した';render();render();assert.equal(applied.length,1,'消したら自動では入れ直さない');
 hook.reset();input.body=body('mercari');render();render();assert.equal(applied.length,2,'再生成のあとは入れ直す');
 input.body=body('mercari');render();render();assert.equal(applied.length,2);
 hook.applyNow();render();render();assert.equal(applied.length,3,'「コメントを反映」で入れ直す');
 input.disabled=true;input.body=body('mercari')+'x';hook.reset();render();assert.equal(applied.length,3,'保存中は変えない');
}
hooks().then(()=>console.log('listing memo notes: ok'),error=>{console.error(error);process.exit(1);});

// 説明文の画面に「コメントを反映」とつなぎがあること
const editor=fs.readFileSync('apps/delivery/src/components/DescriptionEditor.tsx','utf8');
assert(editor.includes('useListingMemoNotes({itemId:task.id'));assert(editor.includes('memoNotes.reset();'));assert(editor.includes("'コメントを反映'"));
