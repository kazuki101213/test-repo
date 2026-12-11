// 2026-12-09 ユーザー指示：仕入れリスト（管理アプリ）で納品担当者を選ぶと出るURL
// （contact.auctions.yahoo.co.jp/trade/top?aid=…#bussan-fill=<仕入れリストID>）で開いたときだけ、
// 購入手続きの画面の「お届け先」に納品担当者の住所を入れる。
// 「確認する」「変更する」などの確定ボタンは押さない（人が内容を確かめて押す）。住所はURLに入れない。
// 2026-12-11 ユーザー指示「Macで開けるようにして」：
//  - このファイルはフリマ取引サポート（DELL）と Amazon商品リスト登録（Mac）で同じものを使う。
//    両方が入ったChromeでは、先に動いた方だけが入れる（data-bussan-fill の印）。
//  - ストアの出品は取引ナビに無い（「取引ナビにアクセスできません」）。注文画面
//    buy.auctions.yahoo.co.jp/order/status → 購入手続きする（/order/review）→ お届け先の「変更」
//    → /order/change/ship-address で入れる。「Yahoo! JAPAN ID登録情報を更新する」は必ず外す
//    （オンのまま「変更する」を押すと、アカウントに登録した住所が書き換わる）。フリガナはDBに無いので空にして手で入れてもらう。
(()=>{
  const CONTACT='https://contact.auctions.yahoo.co.jp',BUY='https://buy.auctions.yahoo.co.jp';
  if(location.origin!==CONTACT&&location.origin!==BUY)return;
  const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const params=new URLSearchParams(location.search);
  const aid=(location.origin===CONTACT?params.get('aid'):params.get('auctionId'))||'';
  if(!/^[a-z]?\d{6,12}$/i.test(aid))return;
  const KEY='bussanFill:'+aid;
  const fromHash=(location.hash.match(/^#bussan-fill=([0-9a-f-]{36})$/)||[])[1]||'';
  // 2つの拡張機能が同じページで動くとき、先に動いた方だけが進める（内容は同じファイル）。
  const root=document.documentElement;
  if(root.hasAttribute('data-bussan-fill'))return;
  if(fromHash&&UUID.test(fromHash)){try{sessionStorage.setItem(KEY,JSON.stringify({id:fromHash,at:Date.now()}));}catch{}history.replaceState(null,'',location.pathname+location.search);}
  let pending=null;try{pending=JSON.parse(sessionStorage.getItem(KEY)||'null');}catch{try{sessionStorage.removeItem(KEY);}catch{}return;}
  const age=Date.now()-Number(pending?.at);
  // 時刻が壊れている・未来・30分より前なら使わずに消す（Codex指摘）
  if(!pending||!UUID.test(pending.id||'')||!Number.isFinite(age)||age<0||age>30*60*1000){if(pending){try{sessionStorage.removeItem(KEY);}catch{}}return;}
  root.setAttribute('data-bussan-fill','1');
  const draftId=pending.id;
  const save=extra=>{try{pending={...pending,...extra};sessionStorage.setItem(KEY,JSON.stringify(pending));}catch{}};
  const drop=()=>{try{sessionStorage.removeItem(KEY);}catch{}};
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  function banner(text,kind){
    let el=document.getElementById('bussan-fill-banner');
    if(!el){el=document.createElement('div');el.id='bussan-fill-banner';document.body.prepend(el);}
    const c=kind==='ok'?['#e6f0e1','#27500a','#9fc17c']:kind==='warn'?['#faeeda','#633806','#ef9f27']:['#fbeaea','#791f1f','#e8a9a9'];
    el.setAttribute('style',`position:sticky;top:0;z-index:2147483647;padding:10px 16px;font-size:14px;line-height:1.6;background:${c[0]};color:${c[1]};border-bottom:2px solid ${c[2]};white-space:pre-line`);
    el.textContent='住所の自動入力：'+text;
  }
  async function waitFor(fn,ms=15000){const end=Date.now()+ms;while(Date.now()<end){const v=fn();if(v)return v;await sleep(250);}return null;}
  function setValue(el,value){
    const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));el.dispatchEvent(new Event('blur',{bubbles:true}));
  }
  const reasons={not_found:'仕入れリストにこの商品が見つかりません（反映済み・削除済みかもしれません）。',mismatch:'仕入れリストの商品とこの取引が一致しません。',no_deliverer:'仕入れリストで納品担当者が選ばれていません。',no_address:'納品担当者の住所が登録されていません。',bad_address:'納品担当者の住所を都道府県・市区町村・番地に分けられません。'};
  async function loadAddress(){
    banner('納品担当者の住所を読み込んでいます…','warn');
    let res;
    try{res=await chrome.runtime.sendMessage({type:'fm:draftFillAddress',draftId,aid});}catch(e){res={ok:false,error:e.message};}
    drop();
    if(!res?.ok){banner('住所を読み込めませんでした（'+(res?.error||res?.message||'不明')+'）。管理アプリにログインしたタブを同じChromeで開いてから、もう一度リンクから開いてください。','ng');return null;}
    const d=res.value??res.data??{};
    if(d.result!=='ok'){banner((reasons[d.result]||'住所を入れられませんでした。')+'住所は入れていません。','ng');return null;}
    return d;
  }
  const accessDenied=()=>/取引ナビにアクセスできません/.test(document.body?.innerText||'');
  async function onTradeTop(){
    const found=await waitFor(()=>{
      const link=[...document.querySelectorAll('a[href]')].find(a=>{try{const u=new URL(a.href);return u.origin===location.origin&&u.pathname==='/buyer/payment/input'&&u.searchParams.get('aid')===aid&&u.searchParams.get('oid');}catch{return false;}});
      return link?{link}:accessDenied()?{denied:true}:null;
    },10000);
    if(found?.denied){
      // ストアの出品は取引ナビに無く、注文画面で手続きする。1回だけ注文画面へ進む（IDが違うときは注文画面でも進めない）。
      if(pending.triedStore){drop();banner('取引ナビにも注文画面にも入れません。落札したYahoo! JAPAN IDでログインしているか確かめてください。住所は入れていません。','ng');return;}
      save({triedStore:true});
      banner('ストアの出品のため、注文画面を開いています…','warn');
      location.assign(`${BUY}/order/status?auctionId=${encodeURIComponent(aid)}#bussan-fill=${draftId}`);
      return;
    }
    if(!found?.link){drop();banner('この取引は購入手続きが済んでいるか、まだ始められないため、住所は入れていません。','warn');return;}
    // 取引ナビで見つけた取引ID（oid）を覚え、購入手続きの画面が同じ取引のときだけ入れる（Codex指摘）
    save({oid:new URL(found.link.href).searchParams.get('oid')});
    banner('購入手続きの画面を開いています…','warn');
    location.assign(found.link.href);
  }
  async function onPaymentInput(){
    const oid=new URLSearchParams(location.search).get('oid')||'';
    if(!pending.oid||pending.oid!==oid){drop();banner('管理アプリのリンクから開いた取引と違うため、住所は入れていません。','ng');return;}
    const d=await loadAddress();if(!d)return;
    // お届け先の選択肢は「変更する」（開閉だけのdiv role=button）を開くまで出ない（2026-12-09 実画面で確認）
    const findOpener=()=>{const head=[...document.querySelectorAll('h2')].find(e=>e.textContent.trim()==='お届け先');return head&&[...document.querySelectorAll('div[role=button]')].find(x=>(head.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_FOLLOWING)&&/変更する/.test(x.textContent));};
    let other=null;
    for(let i=0;i<4&&!other;i++){
      other=document.querySelector('input[type=radio][name=new]');if(other)break;
      const opener=await waitFor(findOpener,10000);if(!opener)break;
      opener.click();
      other=await waitFor(()=>document.querySelector('input[type=radio][name=new]'),4000);
    }
    if(!other){banner('お届け先の欄が見つからないため、住所は入れていません。','ng');return;}
    if(!other.checked)other.click();
    const last=await waitFor(()=>document.querySelector('input[name=lastName]'));
    if(!last){banner('お届け先の入力欄が出ないため、住所は入れていません。','ng');return;}
    await fill(d,{address:'address'});
    finish(d,'「確認する」');
  }
  // ストア：注文の状況 → 「購入手続きする」（/order/review?auctionId=…）へ
  async function onStoreStatus(){
    const link=await waitFor(()=>[...document.querySelectorAll('a[href]')].find(a=>{try{const u=new URL(a.href);return u.origin===BUY&&u.pathname==='/order/review'&&u.searchParams.get('auctionId')===aid;}catch{return false;}}),10000);
    if(!link){drop();banner('この注文は購入手続きが済んでいるか、まだ始められないため（または落札したIDと違うIDでログインしているため）、住所は入れていません。','warn');return;}
    save({store:'review'});
    banner('購入手続きの画面を開いています…','warn');
    location.assign(link.href);
  }
  // ストア：購入内容の確認 → お届け先の「変更」（/order/change/ship-address へ移る）
  async function onStoreReview(){
    if(pending.store!=='review'){drop();return;}
    const opener=await waitFor(()=>{
      const heads=[...document.querySelectorAll('h2,h3')];
      const head=heads.find(e=>e.textContent.trim()==='お届け先');if(!head)return null;
      const next=heads.find(e=>(head.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));
      return [...document.querySelectorAll('a,button,[role=button]')].find(x=>x.textContent.trim()==='変更'&&(head.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_FOLLOWING)&&(!next||(next.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_PRECEDING)));
    },15000);
    if(!opener){drop();banner('お届け先の「変更」が見つからないため、住所は入れていません。','ng');return;}
    save({store:'ship'});
    banner('お届け先の画面を開いています…','warn');
    opener.click();
    // 画面の切り替えがページの読み込みでなく中で行われる場合に備え、移ったら続ける
    const moved=await waitFor(()=>location.pathname.replace(/\/$/,'')==='/order/change/ship-address',10000);
    if(moved){root.removeAttribute('data-bussan-fill');void onStoreShipAddress();}
  }
  // ストア：お届け先の編集
  async function onStoreShipAddress(){
    if(root.getAttribute('data-bussan-fill')==='ship')return;
    root.setAttribute('data-bussan-fill','ship');
    if(pending.store!=='ship'){drop();return;}
    const last=await waitFor(()=>document.querySelector('input[name=lastName]'));
    if(!last){drop();banner('お届け先の入力欄が出ないため、住所は入れていません。','ng');return;}
    // 「Yahoo! JAPAN ID登録情報を更新する」を外せたと確かめられないときは、住所を入れずに止める（Codex指摘）
    if(!await ensureIdUpdateOff()){drop();banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックを確認できない、または外せないため、住所は入れていません。アカウントの登録住所を変えないよう、手で入力してください。','ng');return;}
    const d=await loadAddress();if(!d)return;
    // 「自宅」ではなく「その他」に
    const kind=document.querySelector('select[name=pref]');
    if(kind&&[...kind.options].some(o=>o.value==='other')&&kind.value!=='other'){setValue(kind,'other');await sleep(500);}
    await fill(d,{address:'address1',address2:'address2',kana:['lastNameKana','firstNameKana']});
    if(!await ensureIdUpdateOff()){banner('住所は入れましたが、「Yahoo! JAPAN ID登録情報を更新する」のチェックを外せません。必ず手で外してから「変更する」を押してください（オンのままだとアカウントの登録住所が書き換わります）。','ng');return;}
    finish(d,'「変更する」→「確認する」');
    watchIdUpdate();
  }
  const q=n=>document.querySelector(`[name=${n}]`);
  let missing=[];
  // ストアのお届け先：「Yahoo! JAPAN ID登録情報を更新する」（name=yid）は必ず外す。見つからない・外せないときは失敗扱い。
  // 「その他」を選ぶとこのチェック自体が画面から消える（2026-12-11 実画面で確認）。その他でチェックが無ければ安全。
  const idUpdateImpossible=()=>q('pref')?.value==='other'&&!q('yid');
  async function ensureIdUpdateOff(){
    // 画面の書き換え中にチェックが一時的に消えているだけのこともあるので、1.5秒たっても無いことを確かめる（Codex指摘）
    if(idUpdateImpossible()){await sleep(1500);if(idUpdateImpossible())return true;}
    const yid=await waitFor(()=>q('yid'),5000);
    if(!yid||yid.type!=='checkbox')return false;
    for(let i=0;i<3&&yid.checked;i++){yid.click();await sleep(300);}
    await sleep(300);
    return q('yid')===yid&&!yid.checked;
  }
  // 入れたあとにチェックが戻ったら、外し直して知らせる（画面を離れるまで）。
  // 「変更する」を押した瞬間にもチェックを見て、入っていれば押した操作を止める（Codex指摘：見張りの合間・時間切れの穴をふさぐ）。
  function watchIdUpdate(){
    document.addEventListener('click',event=>{
      const el=event.target instanceof Element?event.target.closest('a,button,[role=button],input[type=submit]'):null;
      if(!el||(el.textContent||el.value||'').trim()!=='変更する')return;
      const yid=q('yid');
      if(idUpdateImpossible()||(yid&&yid.type==='checkbox'&&!yid.checked))return;
      event.preventDefault();event.stopImmediatePropagation();
      if(yid&&yid.checked)yid.click();
      banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックが入っていた（または見つからない）ため、「変更する」を止めました。チェックが外れていることを確かめてから、もう一度押してください。','ng');
    },true);
    let busy=false;
    const timer=setInterval(async()=>{
      if(busy)return;
      const yid=q('yid');
      if(idUpdateImpossible()||(yid&&!yid.checked))return;
      busy=true;
      try{
        if(await ensureIdUpdateOff()){banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックが入っていたので外しました。外れていることを確かめてから「変更する」を押してください。','warn');return;}
        // 外せないときは、入れた住所を消して先へ進めないようにする（Codex指摘）
        clearInterval(timer);
        for(const n of ['lastName','firstName','lastNameKana','firstNameKana','zipCode','city','address1','address2','phoneNumber']){const el=q(n);if(el)setValue(el,'');}
        // 都道府県は空の選択肢があれば空に。無ければ必須欄（名前・郵便番号・市区町村・番地・電話）が空なので「変更する」は通らない
        for(const n of ['prefectureName','prefecture']){const el=q(n);if(el&&[...el.options].some(o=>o.value===''))setValue(el,'');}
        banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックを外せないため、入れた住所を消しました。アカウントの登録住所を変えないよう、チェックを外してから手で入力してください。','ng');
      }finally{busy=false;}
    },1000);
  }
  async function fill(d,{address,address2,kana}){
    missing=[];
    const fit=(name,v)=>{const el=q(name);return String(v).slice(0,el&&el.maxLength>0?el.maxLength:200);};
    const put=(name,value,label)=>{const el=q(name);if(!el||!value){missing.push(label);return;}setValue(el,String(value).slice(0,el.maxLength>0?el.maxLength:200));};
    put('lastName',d.last_name,'姓');put('firstName',d.first_name,'名');
    // フリガナ・建物名は担当者ごとに決めたものを入れる（2026-12-11 ユーザー指示）。無ければ空にして手で入れてもらう
    if(kana){const [lk,fk]=kana;for(const [n,v] of [[lk,d.last_kana],[fk,d.first_kana]]){const el=q(n);if(el)setValue(el,v?fit(n,v):'');}}
    // 建物名の欄がある画面では、番地と建物名を分けて入れる
    const main=address2&&d.building?(d.address_main||d.address):d.address, building=address2?(d.building||''):'';
    put('zipCode',d.zip,'郵便番号');
    const pref=q('prefectureName')||q('prefecture');
    const setPref=()=>{if(!pref||!d.prefecture)return false;const opt=[...pref.options].find(o=>o.value===d.prefecture||o.textContent.trim()===d.prefecture);if(!opt)return false;if(pref.value!==opt.value)setValue(pref,opt.value);return true;};
    if(!setPref())missing.push('都道府県');
    put('city',d.city,'市区町村');put(address,main,'番地・建物');
    if(address2){const el=q(address2);if(el)setValue(el,fit(address2,building));}
    put('phoneNumber',d.phone,'電話番号');
    // 郵便番号を入れるとヤフオクが市区町村・番地を自動で書き換える（2026-12-09 実画面で確認）。落ち着くまで入れ直す
    for(let i=0;i<6;i++){
      await sleep(700);
      let changed=false;
      for(const [name,v] of [['city',d.city],[address,main]]){const el=q(name);if(el&&v&&el.value!==fit(name,v)){setValue(el,fit(name,v));changed=true;}}
      if(address2){const el=q(address2);if(el&&el.value!==fit(address2,building)){setValue(el,fit(address2,building));changed=true;}}
      if(pref&&d.prefecture&&pref.value!==d.prefecture&&setPref())changed=true;
      if(!changed&&i>=2)break;
    }
  }
  function finish(d,buttons){
    const kanaNeeded=!!q('lastNameKana')&&!(q('lastNameKana').value&&q('firstNameKana')?.value);
    const yid=q('yid');const idOk=idUpdateImpossible()||(!!yid&&!yid.checked);
    const who=[d.last_name,d.first_name].filter(Boolean).join(' ');
    const lines=[`お届け先に ${who} さんの住所を入れました。`];
    if(kanaNeeded)lines.push('【要入力】フリガナ（セイ・メイ）は手で入れてください。');
    if(missing.length)lines.push(`【要確認】入っていない欄があります：${missing.join('・')}（手で入れてください）`);
    if(!idOk)lines.push('【注意】「Yahoo! JAPAN ID登録情報を更新する」のチェックを外せませんでした。必ず外してから進めてください。');
    else if(q('pref'))lines.push('お届け先は「その他」にし、「Yahoo! JAPAN ID登録情報を更新する」はオフです（アカウントの登録住所は変えません）。');
    lines.push(`内容を確かめてから、ご自身で${buttons}を押してください（拡張機能は押しません）。`);
    banner(lines.join('\n'),missing.length||kanaNeeded||!idOk?'warn':'ok');
    (kanaNeeded?q('lastNameKana'):q('lastName'))?.scrollIntoView({block:'center'});
  }
  const p=location.pathname.replace(/\/$/,'');
  if(location.origin===CONTACT){
    if(p==='/trade/top'||p==='/buyer/top')void onTradeTop();
    else if(p==='/buyer/payment/input')void onPaymentInput();
    else root.removeAttribute('data-bussan-fill');
  }else{
    if(p==='/order/status')void onStoreStatus();
    else if(p==='/order/review')void onStoreReview();
    else if(p==='/order/change/ship-address')void onStoreShipAddress();
    else root.removeAttribute('data-bussan-fill');
  }
})();
