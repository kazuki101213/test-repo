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
  // 2026-12-16：同じ取引画面を開いているタブにリンクを貼ると # から後ろしか変わらず、Chromeはページを読み込み直さないため、
  // 自動入力が始まらなかった。リンクの印が付いたら、自分で読み込み直して最初から始める（印は読み込み後に消すので繰り返さない。入力中の画面では読み込み直さない）。
  window.addEventListener('hashchange',()=>{const id=(location.hash.match(/^#bussan-fill=([0-9a-f-]{36})$/)||[])[1]||'';if(UUID.test(id)&&/^\/(trade\/top|buyer\/top|order\/status)\/?$/.test(location.pathname))location.reload();});
  const params=new URLSearchParams(location.search);
  const aid=(location.origin===CONTACT?params.get('aid'):params.get('auctionId'))||'';
  if(!/^[a-z]?\d{6,12}$/i.test(aid))return;
  const KEY='bussanFill:'+aid;
  const fromHash=(location.hash.match(/^#bussan-fill=([0-9a-f-]{36})$/)||[])[1]||'';
  // 2つの拡張機能が同じページで動くとき、先に動いた方だけが進める（内容は同じファイル）。
  const root=document.documentElement;
  if(root.hasAttribute('data-bussan-fill'))return;
  if(fromHash&&UUID.test(fromHash)){try{sessionStorage.setItem(KEY,JSON.stringify({id:fromHash,at:Date.now()}));}catch{}history.replaceState(null,'',location.pathname+location.search);}
  // 2026-12-11 ユーザー指示「支払い方法もAmexの下4桁1004にして」：ストアの住所を入れたあと、注文画面に戻ったら
  // 支払い方法の画面でクレジットカード（AMEX 下4桁1004）を選ぶところまで進める。「変更する」「確認し購入を進める」は押さない。
  const PAYKEY='bussanPay:'+aid, PAY_CARD={brand:/AMEX/i,last4:'1004'};
  let payState=null,payOnly=false,shipFilled=false;
  if(location.origin===BUY&&!sessionStorage.getItem(KEY)){
    try{payState=JSON.parse(sessionStorage.getItem(PAYKEY)||'null');}catch{payState=null;}
    const pAge=Date.now()-Number(payState?.at);
    if(payState&&Number.isFinite(pAge)&&pAge>=0&&pAge<=30*60*1000)payOnly=true;
    else{payState=null;try{sessionStorage.removeItem(PAYKEY);}catch{}}
  }
  // 取引ナビ（個人出品）の購入手続きの画面でも、支払い方法を AMEX 1004 に合わせる（2026-12-11 ユーザー指示「取引ナビもやって」「先に作っておいて」）。
  // 画面の作りは未確認のため、AMEX と下4桁1004 の選択肢がちょうど1つ見つかったときだけ選び、ボタンは押さない。
  const contactPayPage=location.origin===CONTACT&&location.pathname.replace(/\/$/,'')==='/buyer/payment/input';
  if(!payOnly&&contactPayPage&&!sessionStorage.getItem(KEY)){payOnly=true;payState={contact:true};}
  let pending=null;try{pending=JSON.parse(sessionStorage.getItem(KEY)||'null');}catch{try{sessionStorage.removeItem(KEY);}catch{}return;}
  const age=Date.now()-Number(pending?.at);
  // 時刻が壊れている・未来・30分より前なら使わずに消す（Codex指摘）
  if(!payOnly&&(!pending||!UUID.test(pending.id||'')||!Number.isFinite(age)||age<0||age>30*60*1000)){if(pending){try{sessionStorage.removeItem(KEY);}catch{}}return;}
  root.setAttribute('data-bussan-fill','1');
  const draftId=pending?.id;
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
    void onContactPay(true);
  }
  // 2026-12-16 ユーザー指摘「BDZ-ZT1500の取引画面のリンク押しても住所入力されない」：送料の連絡がある取引は、取引ナビから
  // 「取引情報の入力」（/buyer/edit）へ進み、お届け先の欄の作りが違う（都道府県も文字の欄、番地と建物は1つの欄）。
  // 「その他の住所」を選んで入れるだけで、落札者情報（アカウントの情報）は触らず、「決定する」も押さない。
  async function onTradeEdit(){
    const oid=new URLSearchParams(location.search).get('oid')||'';
    const f=await waitFor(()=>{const x=document.querySelector('form[name=tradeForm]');return x&&x.querySelector('#SendAddress2')&&x.querySelector('[name=shipPhoneNumber0]')?x:null;});
    if(!f){drop();banner('お届け先の欄が見つからないため、住所は入れていません。','ng');return;}
    const el=n=>f.querySelector(`[name="${n}"]`);
    if(!oid||el('aid')?.value!==aid||el('oid')?.value!==oid||(pending.oid&&pending.oid!==oid)){drop();banner('管理アプリのリンクから開いた取引と違うため、住所は入れていません。','ng');return;}
    const d=await loadAddress();if(!d)return;
    const other=f.querySelector('#SendAddress2');
    if(!other.checked)other.click();
    const shown=await waitFor(()=>other.checked&&el('shipLastName0')?.getClientRects().length,5000);
    if(!shown){banner('「その他の住所」の入力欄が出ないため、住所は入れていません。','ng');return;}
    const rows=[['shipLastName0',d.last_name,'姓'],['shipFirstName0',d.first_name,'名'],['shipZipCode0',d.zip,'郵便番号'],['shipPrefecture0',d.prefecture,'都道府県'],['shipCity0',d.city,'市区町村'],['shipAddress10',d.address,'番地・建物'],['shipPhoneNumber0',d.phone,'電話番号']];
    // 前に入っていた別の人の住所が混ざらないよう、値が無い欄は空にする
    for(const [n,v] of rows){const x=el(n);if(x)setValue(x,String(v||''));}
    // ページが欄を書き換えることがあるので、落ち着くまで入れ直す
    for(let i=0;i<4;i++){
      await sleep(600);
      let changed=false;
      for(const [n,v] of rows){const x=el(n);if(x&&x.value!==String(v||'')){setValue(x,String(v||''));changed=true;}}
      if(!changed&&i>=1)break;
    }
    const bad=rows.filter(([n,v])=>!v||el(n)?.value!==String(v)).map(r=>r[2]);
    if(!other.checked){banner('お届け先が「その他の住所」になっていません。手で「その他の住所」を選び、住所を確かめてください。','ng');return;}
    const who=[d.last_name,d.first_name].filter(Boolean).join(' ');
    const lines=[`お届け先の「その他の住所」に ${who} さんの住所を入れました。`];
    if(bad.length)lines.push(`【要確認】入っていない欄があります：${bad.join('・')}（手で入れてください）`);
    lines.push('内容を確かめてから、ご自身で「決定する」を押してください（拡張機能は押しません。決定したあとは変更できません）。');
    lines.push('支払い方法は、出品者から送料の連絡が来たあとの画面で選びます。');
    banner(lines.join('\n'),bad.length?'warn':'ok');
    other.scrollIntoView({block:'center'});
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
    // 読み込み直して注文画面に戻ったとき（お届け先を入れたあと）は、支払い方法の処理へ引き継ぐ
    if(pending.store==='ship'){
      drop();
      try{payState=JSON.parse(sessionStorage.getItem(PAYKEY)||'null');}catch{payState=null;}
      const pa=Date.now()-Number(payState?.at);
      if(payState&&Number.isFinite(pa)&&pa>=0&&pa<=30*60*1000)void onPayReview();
      return;
    }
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
    finish(d,'「変更する」');
    shipFilled=true;
    // 「変更する」を押して注文画面に戻ったら、支払い方法をAMEX 1004に合わせる
    try{sessionStorage.setItem(PAYKEY,JSON.stringify({at:Date.now()}));}catch{}
    {const el=document.getElementById('bussan-fill-banner');if(el)el.textContent+=`\n「変更する」を押して注文画面に戻ると、続けて支払い方法を AMEX（下4桁${PAY_CARD.last4}）に合わせます。`;}
    watchIdUpdate();
    void payAfterShip();
  }
  // 2026-12-11 ユーザー指示「住所は変わってるのに支払い方法が変わってない」：注文画面へは読み込み直しなしで戻るので、
  // 戻ったのを見て支払い方法の処理を始める（30分まで）。読み込み直して戻った場合は onStoreReview が引き継ぐ。
  async function payAfterShip(){
    const back=await waitFor(()=>location.origin===BUY&&location.pathname.replace(/\/$/,'')==='/order/review'&&new URLSearchParams(location.search).get('auctionId')===aid,30*60*1000);
    // 2026-12-12：画面の切り替えで <html> の印（data-bussan-fill）が消されることがあり、支払い方法の処理が黙って止まっていた。
    // 印ではなく、この画面の中で住所を入れ終えたかどうか（shipFilled）で判断する。
    if(!back||!shipFilled)return;
    shipFilled=false;
    drop();
    try{payState=JSON.parse(sessionStorage.getItem(PAYKEY)||'null');}catch{payState=null;}
    if(!payState)return;
    root.setAttribute('data-bussan-fill','payreview');
    void onPayReview();
  }
  const q=n=>document.querySelector(`[name=${n}]`);
  const onShipPage=()=>location.origin===BUY&&location.pathname.replace(/\/$/,'')==='/order/change/ship-address';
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
      if(!onShipPage())return;
      const yid=q('yid');
      if(idUpdateImpossible()||(yid&&yid.type==='checkbox'&&!yid.checked))return;
      event.preventDefault();event.stopImmediatePropagation();
      if(yid&&yid.checked)yid.click();
      banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックが入っていた（または見つからない）ため、「変更する」を止めました。チェックが外れていることを確かめてから、もう一度押してください。','ng');
    },true);
    let busy=false;
    const timer=setInterval(async()=>{
      if(busy)return;
      // 2026-12-11：注文画面はページを読み込み直さずに切り替わるので、お届け先の画面を離れたら見張りをやめる
      //（離れたあとも動いて、注文画面で「入れた住所を消しました」と誤って出ていた）
      if(!onShipPage()){clearInterval(timer);return;}
      const yid=q('yid');
      // 2026-12-12：「変更する」を押したあと注文画面に切り替わるまで、入力欄（チェックも）が一度消える。
      // チェックが無いのを「外せない」と取り違えて住所を消し、注文画面に誤った知らせが残っていた（Macで実際に発生）。
      // チェックが画面にあってオンのときだけ外しにいく（チェックが無いときに「変更する」を押すのは、押した瞬間の見張りが止める）。
      if(idUpdateImpossible()||!yid||!yid.checked)return;
      busy=true;
      try{
        const off=await ensureIdUpdateOff();
        if(!onShipPage()){clearInterval(timer);return;}
        // 外せなかったときも、今そのチェックが画面にあってオンのままでなければ（消えた・作り直された・外れた）住所は消さない（Codex指摘）
        if(!off){const now=q('yid');if(!now||now.type!=='checkbox'||!now.checked)return;}
        if(off){banner('「Yahoo! JAPAN ID登録情報を更新する」のチェックが入っていたので外しました。外れていることを確かめてから「変更する」を押してください。','warn');return;}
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
    // 2026-12-16：「登録情報を更新する」の欄はストアの注文画面にだけある。取引ナビでは無いのが普通なので、無くても注意を出さない。
    const yid=q('yid');const idOk=idUpdateImpossible()||(yid?!yid.checked:location.origin===CONTACT);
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
  const savePay=extra=>{try{payState={...payState,...extra};sessionStorage.setItem(PAYKEY,JSON.stringify(payState));}catch{}};
  const dropPay=()=>{try{sessionStorage.removeItem(PAYKEY);}catch{}};
  const isPayCard=t=>PAY_CARD.brand.test(t)&&new RegExp('\\*{4}\\s*'+PAY_CARD.last4+'\\b').test(t);
  const cardLabel='AMEX（下4桁'+PAY_CARD.last4+'）';
  function payBanner(text,kind){banner(text,kind);const el=document.getElementById('bussan-fill-banner');if(el)el.textContent=el.textContent.replace(/^住所の自動入力：/,'支払い方法：');}
  // 注文画面：支払い方法がAMEX 1004ならおしまい。違えば支払い方法の画面へ（1回だけ）
  async function onPayReview(){
    // 画面の読み込みが済み、お支払い方法の「変更」が出るまで待つ（2026-12-11 実画面で、早すぎて見つからなかった）
    const found=await waitFor(()=>{
      const head=[...document.querySelectorAll('h2,h3')].find(e=>e.textContent.trim()==='お支払い方法');if(!head)return null;
      const next=[...document.querySelectorAll('h2')].find(e=>head.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING);if(!next)return null;
      const link=[...document.querySelectorAll('a,button,[role=button]')].find(x=>x.textContent.trim()==='変更'&&(head.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_FOLLOWING)&&(next.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_PRECEDING));
      return link?{head,next,link}:null;
    },20000);
    if(!found){dropPay();payBanner('お支払い方法の「変更」が見つかりません。手で選んでください。','ng');return;}
    const {head,next,link}=found;
    await sleep(500);
    const range=document.createRange();range.setStartBefore(head);range.setEndBefore(next);
    const text=range.toString();
    if(isPayCard(text)){dropPay();payBanner(`支払い方法はクレジットカード ${cardLabel} です。内容を確かめてから、ご自身で「確認し購入を進める」を押してください（拡張機能は押しません）。`,'ok');return;}
    if(payState.tried){dropPay();payBanner(`支払い方法を ${cardLabel} にできませんでした。お支払い方法の「変更」から手で選んでください。`,'ng');return;}
    savePay({tried:true});
    payBanner(`支払い方法を ${cardLabel} にするため、支払い方法の画面を開いています…`,'warn');
    link.click();
    const moved=await waitFor(()=>location.pathname.replace(/\/$/,'')==='/order/change/pay-method',10000);
    if(moved){root.setAttribute('data-bussan-fill','pay');void onPayMethod();}
  }
  // 支払い方法の画面：「クレジットカード」を選び、カードの選択でAMEX 1004を選ぶ。最後の「変更する」は人が押す
  async function onPayMethod(){
    if(root.getAttribute('data-bussan-pay')==='1')return;
    root.setAttribute('data-bussan-pay','1');
    // 再読み込みしても選び直しは1回だけ（Codex指摘）
    if(payState.methodTried){payBanner(`支払い方法の画面です。${cardLabel} になっているか確かめて、ご自身で「変更する」を押してください。`,'warn');return;}
    savePay({methodTried:true});
    const radio=await waitFor(()=>document.querySelector('input[type=radio][name=pay_method][value=payment_a1]'));
    if(!radio){payBanner('「クレジットカード」の選択肢が見つかりません。手で選んでください。','ng');return;}
    if(!radio.checked){radio.click();await sleep(800);}
    const opener=await waitFor(()=>[...document.querySelectorAll('a,button,[role=button]')].find(x=>x.textContent.trim()==='変更'&&(radio.compareDocumentPosition(x)&Node.DOCUMENT_POSITION_FOLLOWING)),5000);
    if(!opener){payBanner('カードの「変更」が見つかりません。手で選んでください。','ng');return;}
    opener.click();
    const cards=await waitFor(()=>{const l=[...document.querySelectorAll('input[type=radio][name=selectCard]')];return l.length?l:null;},10000);
    if(!cards){payBanner('カードの一覧が出ません。手で選んでください。','ng');return;}
    const labelOf=r=>(r.closest('label')||r.parentElement?.parentElement||r.parentElement)?.innerText.replace(/\s+/g,' ')||'';
    const want=cards.filter(r=>isPayCard(labelOf(r)));
    if(want.length!==1){payBanner(`登録カードに ${cardLabel} が${want.length?'複数':'見つかり'}ません。手で選んでください。`,'ng');return;}
    if(!want[0].checked){want[0].click();await sleep(500);}
    let modal=want[0];while(modal&&![...modal.querySelectorAll('a,button')].some(x=>x.textContent.trim()==='変更する'))modal=modal.parentElement;
    // 押すのは「クレジットカードを選択」の小窓の中の「変更する」だけ（Codex指摘）
    // 題名「クレジットカードを選択」は少し外側にある（2026-12-11 実画面）。3段上までに題名があることを確かめる
    let dialog=modal;for(let i=0;i<4&&dialog&&!/クレジットカードを選択/.test(dialog.innerText);i++)dialog=dialog.parentElement;
    const apply=modal&&dialog&&/クレジットカードを選択/.test(dialog.innerText)&&!dialog.contains(document.querySelector('input[name=pay_method]'))&&[...modal.querySelectorAll('a,button')].find(x=>x.textContent.trim()==='変更する');
    if(!apply||!want[0].checked){payBanner('カードを選べませんでした。手で選んでください。','ng');return;}
    // カードの選択画面の「変更する」は、この画面でのカードの選び直し（注文の確定ではない）
    apply.click();
    const ok=await waitFor(()=>{if(location.pathname.replace(/\/$/,'')!=='/order/change/pay-method')return false;if(dialog.isConnected&&dialog.getClientRects().length&&getComputedStyle(dialog).visibility!=='hidden')return false;const blk=radio.closest('li,section')||radio.parentElement?.parentElement?.parentElement;return blk&&isPayCard(blk.innerText.replace(/\s+/g,' '))&&radio.checked;},8000);
    if(!ok){payBanner(`${cardLabel} に切り替わったか確かめられません。画面を見て、手で選んでください。`,'ng');return;}
    payBanner(`支払い方法をクレジットカード ${cardLabel} にしました。内容を確かめてから、ご自身で「変更する」を押してください（拡張機能は押しません）。`,'warn');
    document.querySelector('input[name=pay_method][value=payment_a1]')?.scrollIntoView({block:'center'});
  }
  // 取引ナビの支払い方法（画面の作りは未確認。2026-12-11 仮に作成）
  const isPayCardLoose=t=>/AMEX|アメリカン・?エキスプレス|American\s*Express/i.test(t)&&new RegExp('(\\*{2,}|＊{2,}|・{2,}|x{2,}|下4桁|末尾)\\s*[-－]?\\s*'+PAY_CARD.last4+'(?![0-9])','i').test(t);
  // 選択肢の文字は、その選択肢だけを囲む範囲から取る（他の選択肢の文字を混ぜない。Codex指摘）
  const labelText=el=>{
    const own=el.closest('label')||(el.id&&document.querySelector(`label[for="${CSS.escape(el.id)}"]`));
    let t='';
    if(own&&own.querySelectorAll('input[type=radio]').length<=1)t=own.innerText;
    else{
      let box=null;
      for(let n=el.parentElement;n&&n!==document.body;n=n.parentElement){
        const rs=[...n.querySelectorAll('input[type=radio]')].filter(r=>!el.name||r.name===el.name);
        if(rs.length!==1||[...n.querySelectorAll('input[type=radio]')].length!==1)break;
        box=n;
      }
      t=box?.innerText||'';
    }
    return t.replace(/\s+/g,' ').trim();
  };
  async function onContactPay(afterAddress){
    if(root.getAttribute('data-bussan-cpay')==='1')return;
    root.setAttribute('data-bussan-cpay','1');
    const keep=afterAddress?document.getElementById('bussan-fill-banner')?.textContent||'':'';
    const say=(text,kind)=>{payBanner(text,kind);if(keep){const el=document.getElementById('bussan-fill-banner');if(el)el.textContent=keep+'\n'+el.textContent;}};
    await waitFor(()=>/お支払い|支払い方法/.test(document.body?.innerText||''),15000);
    await sleep(1000);
    const find=()=>{
      const radios=[...document.querySelectorAll('input[type=radio]')].filter(r=>isPayCardLoose(labelText(r)));
      const options=[...document.querySelectorAll('select option')].filter(o=>isPayCardLoose(o.textContent));
      return [...radios,...options];
    };
    let hits=find();
    if(!hits.length){
      // 2026-12-12 実画面（ユーザー指摘「AMEXを自動で選択できなかった」）：「クレジットカード払い」は
      // 「その他の支払い方法を選択する」を開くまで画面に無い。無ければ開いてから探す（開くだけで、確定はしない）
      const creditRadios=()=>[...document.querySelectorAll('input[type=radio]')].filter(r=>/^クレジットカード/.test(labelText(r)));
      if(!creditRadios().length){
        const more=[...document.querySelectorAll('[role=button]')].filter(e=>e.textContent.trim()==='その他の支払い方法を選択する');
        if(more.length===1){more[0].click();await waitFor(()=>creditRadios().length,5000);}
      }
      // クレジットカードを選ぶとカードの選択（下4桁 1004 American Express など）が出る
      const credit=creditRadios();
      if(credit.length===1){if(!credit[0].checked)credit[0].click();hits=(await waitFor(()=>{const h=find();return h.length?h:null;},5000))||[];}
    }
    if(hits.length!==1){
      say(hits.length?`AMEX（下4桁${PAY_CARD.last4}）らしい選択肢が複数あるため、選んでいません。支払い方法は手で選んでください。`:`この画面では AMEX（下4桁${PAY_CARD.last4}）を自動で選べませんでした。支払い方法は手で選んでください。`,'warn');
      return;
    }
    const hit=hits[0];
    if(hit.tagName==='OPTION'){const sel=hit.closest('select');if(sel&&sel.value!==hit.value)setValue(sel,hit.value);}
    else if(!hit.checked)hit.click();
    await sleep(600);
    const ok=hit.tagName==='OPTION'?hit.closest('select')?.value===hit.value:hit.checked;
    if(!ok){say(`AMEX（下4桁${PAY_CARD.last4}）を選べませんでした。支払い方法は手で選んでください。`,'ng');return;}
    say(`支払い方法に AMEX（下4桁${PAY_CARD.last4}）を選びました。内容を確かめてから、ご自身で次へ進むボタンを押してください（拡張機能は押しません）。`,'warn');
  }
  const p=location.pathname.replace(/\/$/,'');
  if(payOnly&&payState?.contact){
    void onContactPay(false);
  }else if(payOnly){
    if(p==='/order/review')void onPayReview();
    else if(p==='/order/change/pay-method')void onPayMethod();
    else root.removeAttribute('data-bussan-fill');
  }else if(location.origin===CONTACT){
    if(p==='/trade/top'||p==='/buyer/top')void onTradeTop();
    else if(p==='/buyer/payment/input')void onPaymentInput();
    else if(p==='/buyer/edit')void onTradeEdit();
    else root.removeAttribute('data-bussan-fill');
  }else{
    if(p==='/order/status')void onStoreStatus();
    else if(p==='/order/review')void onStoreReview();
    else if(p==='/order/change/ship-address')void onStoreShipAddress();
    else root.removeAttribute('data-bussan-fill');
  }
})();
