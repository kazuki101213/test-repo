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

// 2026-12-29：コメントが「本体のみ」のときの文も、3つの販売先に入る
assert(/《商品状態》\n●本体のみです。/.test(notes.insertMemoNotes(body('amazon'),'amazon',['本体のみです。'])));
assert(notes.insertMemoNotes(body('mercari'),'mercari',['本体のみです。']).includes('本体のみです。\n\n1枚目に写っているもののみです。'));
assert(notes.insertMemoNotes(body('yahoo-auction'),'yahoo-auction',['本体のみです。']).includes('本体のみです。\n素人保管ですので'));

// 目印が無い手入力の説明文：最後に足す
assert.equal(notes.insertMemoNotes('手入力の本文\n','mercari',line),'手入力の本文\n\nイヤホンは付属しません。');
assert.equal(notes.insertMemoNotes('手入力の本文','yahoo-auction',line),'手入力の本文\nイヤホンは付属しません。');
assert.equal(notes.insertMemoNotes('手入力の本文','amazon',line),'手入力の本文\n●イヤホンは付属しません。');

// 画面のつなぎ：自動で1回入れる。消したら入れ直さない。再生成・「コメントを反映」で入れ直す。コメントが無ければ呼ばない。
// 2026-12-20：動作の不具合を入れるときは、ひな形の「動作は確認済み」を外す。傷・欠品・リモコンだけの話では外さない。
{
 const recorder='ブルーレイレコーダー',bad=['ディスクの読み込みができません。'];
 const m=notes.insertMemoNotes(body('mercari',recorder),'mercari',bad);assert(m.startsWith('ディスクの読み込みができません。\n\n1枚目に写っているもののみです。'),m);assert(!/確認済み|BD、DVD再生/.test(m));
 const a=notes.insertMemoNotes(body('amazon',recorder),'amazon',bad);assert(a.includes('《商品状態》\n●ディスクの読み込みができません。'));assert(!a.includes('の確認 】をしております'));assert(a.includes('十分な検品をして'));
 for(const keep of [['前面パネルに破損があります。'],['イヤホンは付属しません。'],['リモコンの操作ができません。']]){assert(notes.insertMemoNotes(body('mercari',recorder),'mercari',keep).includes('上記動作は確認済みです。'),keep[0]);assert(notes.insertMemoNotes(body('amazon',recorder),'amazon',keep).includes('の確認 】をしております'),keep[0]);}
 for(const product of ['モニター','テレビ','小物'])assert(!/確認済み|問題なく使用/.test(notes.insertMemoNotes(body('mercari',product),'mercari',['電源が入りません。'])),product);
 assert.equal(notes.insertMemoNotes(m,'mercari',bad),m);
 {const scr=notes.insertMemoNotes(body('mercari','モニター'),'mercari',['画面に割れがあります。']);assert(!scr.includes('画面に大きな傷は有りません'));assert(scr.includes('動作は確認済みです。'));assert(body('mercari','モニター').includes('画面に大きな傷は有りません'));}
 const y=body('yahoo-auction',recorder);assert(y.includes('リモコンが行方不明'));assert.deepEqual([...notes.notesForBody(y,['リモコンの操作ができません。',...bad])],bad);
 assert.equal(notes.notesForBody(body('mercari',recorder),['リモコンの操作ができません。']).length,1);
}

// 2026-12-30：一部だけ動く商品は、動かない所と動く所の両方が入り、ひな形の「動作は確認済み」は外れる
for(const both of [['BDは読み込みできません。','DVDは再生できます。'],['BDの読込しません。','DVDは再生できます。'],['DVDの再生ができません。','地上波の受信・録画、BDの再生、ディスクの開閉はできます。']]){
 const recorder='ブルーレイレコーダー';
 const a=notes.insertMemoNotes(body('amazon',recorder),'amazon',both);assert(a.includes(`《商品状態》\n●${both[0]}\n●${both[1]}`),a);assert(!a.includes('の確認 】をしております'),a);
 const m=notes.insertMemoNotes(body('mercari',recorder),'mercari',both);assert(m.startsWith(`${both[0]}\n${both[1]}\n\n1枚目に`),m);assert(!/確認済み|BD、DVD再生/.test(m));
 const y=notes.insertMemoNotes(body('yahoo-auction',recorder),'yahoo-auction',both);assert(y.includes(`${both[0]}\n${both[1]}\n素人保管ですので`),y);
 for(const [target,text] of [['amazon',a],['mercari',m],['yahoo-auction',y]])assert.equal(notes.insertMemoNotes(text,target,both),text);
}

async function hooks(){
 let state=[],index=0,effects=[],apiCalls=0,resolve,applied=[];
 const react={useRef(value){const i=index++;state[i]??={current:value};return state[i];},useState(value){const i=index++;if(!(i in state))state[i]=value;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v;}];},useEffect(fn,deps){const i=index++;if(!state[i]||deps.some((v,n)=>v!==state[i].deps[n])){state[i]?.cleanup?.();state[i]={deps};effects.push(()=>state[i].cleanup=fn());}}};
 const {useListingMemoNotes}=load('apps/delivery/src/useListingMemoNotes.ts',{'react':react,'./api':{generateListingMemoNotes:async()=>{apiCalls++;return await new Promise(r=>resolve=r);}},'./listingMemoNotes':notes});
 const input={itemId:'item',target:'mercari',category:'小物',source:'',body:body('mercari'),disabled:false,apply:v=>{applied.push(v);input.body=v;}};
 let hook;function render(){index=0;hook=useListingMemoNotes(input);effects.splice(0).forEach(fn=>fn());return hook;}
 const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
 render();assert.equal(apiCalls,0,'コメントが無ければGeminiを呼ばない');
 input.source='説明文にイヤホンがついていないことを記載お願いします。';render();assert.equal(apiCalls,1);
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
