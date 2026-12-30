// 追跡番号が空の商品は、受取の確認画面で番号を入れるまで受取を確定できない（2026-12-30）
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const compile=file=>ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const jsx=(type,props)=>({type,props});
const all=n=>!n||typeof n!=='object'?[]:Array.isArray(n)?n.flatMap(all):[n,...all(n.props?.children)];
const text=n=>n==null||typeof n==='boolean'?'':typeof n!=='object'?String(n):Array.isArray(n)?n.map(text).join(''):text(n.props?.children);
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
const body={item_id:'body',sku:'2739-AAII-test',title:'BDZ-ZW2700',is_accessory:false},remote={item_id:'remote',sku:'2739-AAII-remote',title:'リモコン',is_accessory:true};
function open({missing=[],loadError,receiveError}={}){
 let cursor=0,hooks=[],effects=[],tree;const calls=[],state={received:0,closed:0,receiveError};
 const react={useState(v){const n=cursor++;hooks[n]??={value:v};return[hooks[n].value,next=>{hooks[n].value=typeof next==='function'?next(hooks[n].value):next;}];},useRef(v){return hooks[cursor++]??={current:v};},useEffect(run){const n=cursor++;if(!hooks[n]){hooks[n]={};effects.push(run);}}};
 const Confirmation=()=>null;
 const load=(file,imports)=>{const c={exports:{},require:id=>imports[id]??({})};vm.runInNewContext(compile(file),c);return c.exports;};
 const base={react,'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'}};
 const editor=load('apps/delivery/src/components/InlineFieldEditor.tsx',{...base,'@bussan/shared':{CONDITIONS:[]}});
 const Receive=load('apps/delivery/src/components/ReceiveConfirmation.tsx',{...base,'./InlineFieldEditor':editor,'./WorkflowConfirmation':{default:Confirmation},'../api':{
  fetchReceiveMissingTracking:async()=>{if(loadError)throw loadError;return missing;},
  receiveInventoryItem:async(...args)=>{calls.push(args);if(state.receiveError)throw state.receiveError;}}}).default;
 const props={button:{key:'receive',label:'受取'},task:{id:'body',status:'受取前'},requestId:'request-1',onReceived:async()=>{state.received++;},onCancel:()=>{state.closed++;}};
 const render=()=>{cursor=0;tree=Receive(props);effects.splice(0).forEach(run=>run());return tree;};
 render();
 return {calls,state,render,get tree(){return tree;},inputs:()=>all(tree).filter(n=>n.type==='input'),type(index,value){all(tree).filter(n=>n.type==='input')[index].props.onChange({target:{value}});render();}};
}
(async()=>{
 // 読み込み中は確定できない → 番号が空なら欄が出て、入れるまで確定できない
 let view=open({missing:[body]});
 assert.equal(view.tree.props.confirmDisabled,true);await settle();view.render();
 assert.equal(view.inputs().length,1);assert.equal(view.tree.props.confirmDisabled,true);
 view.tree.props.onConfirm();await settle();assert.equal(view.calls.length,0,'Receive ran without a tracking number');
 view.type(0,'番号なし');assert.equal(view.tree.props.confirmDisabled,true);assert(text(view.tree).includes('数字・英字・ハイフン'));
 view.type(0,' １２３４ー5678 9012 ');assert.equal(view.tree.props.confirmDisabled,false);
 view.tree.props.onConfirm();view.tree.props.onConfirm();await settle();
 assert.equal(view.calls.length,1,'Double tap must receive once');
 assert.equal(JSON.stringify(view.calls[0][1]),JSON.stringify({body:'1234-56789012'}));assert.equal(view.calls[0][2],'request-1');
 assert.deepEqual([view.state.received,view.state.closed],[1,1]);
 // 本体と付属品の両方が空なら、両方入れるまで確定できない
 view=open({missing:[body,remote]});await settle();view.render();
 assert.equal(view.inputs().length,2);assert(text(view.tree).includes('本体：BDZ-ZW2700'));assert(text(view.tree).includes('付属品：リモコン'));
 view.type(0,'111122223333');assert.equal(view.tree.props.confirmDisabled,true);
 view.type(1,'444455556666');assert.equal(view.tree.props.confirmDisabled,false);
 // 番号がそろっている商品と追跡番号のない発送は、今までどおり確認だけ
 view=open();await settle();view.render();
 assert.equal(view.inputs().length,0);assert.equal(view.tree.props.confirmDisabled,false);
 view.tree.props.onConfirm();await settle();assert.equal(view.calls.length,1);
 // 失敗したら理由を出し、入れた番号を残して閉じない
 view=open({missing:[body],receiveError:{message:'状態が更新されています。一覧を再読み込みしてください'}});await settle();view.render();
 view.type(0,'123456789012');view.tree.props.onConfirm();await settle();view.render();
 assert(text(view.tree).includes('状態が更新されています'));assert.equal(view.inputs()[0].props.value,'123456789012');assert.deepEqual([view.state.received,view.state.closed],[0,0]);
 view=open({loadError:{message:'この商品を操作できません'}});await settle();view.render();
 assert.equal(view.tree.props.confirmDisabled,true);assert(text(view.tree).includes('この商品を操作できません'));
 // 受取ボタンはこの確認画面を通る
 const controls=fs.readFileSync('apps/delivery/src/components/WorkflowControls.tsx','utf8');
 assert(controls.includes("confirming?.key==='receive'&&<ReceiveConfirmation"));assert(controls.includes("!['supplier_return_complete','work_complete','receive'].includes(confirming.key)"));
 console.log('PASS: receive needs a tracking number for the body and linked accessories, and saves them together');
})().catch(error=>{console.error(error);process.exitCode=1;});
