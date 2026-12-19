import {createClient} from 'npm:@supabase/supabase-js@2.45.4';
import {amazonCredentials,AmazonAccountError,type AmazonAccountId} from '../_shared/amazonAccounts.ts';
import {verifyAmazonPhotoCopies,type SignatureStore} from '../_shared/amazonImageVerification.ts';
import {expectedSellerIds} from '../_shared/amazonTenant.ts';
import {estimateBattery} from '../_shared/amazonBattery.ts';
// 3アプリ化 第5段階：出品者IDはアプリごとの設定から。設定が無いアプリは今までの値。
const listingSellerIds=expectedSellerIds({'amazon-1':'A1WI3OGPE43N2T','amazon-2':'A3E7BXJWH9TP11'});
const marketplace='A1VC38T7YXB528',endpoint='https://sellingpartnerapi-fe.amazon.com';
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS','Content-Type':'application/json','Cache-Control':'no-store'};
export class SafeError extends Error{constructor(public status:number,message:string,public extra:Record<string,unknown>={}){super(message)}}
type Obj=Record<string,any>;
export type ListingItem={id:string;sku:string;asin:string|null;condition:string|null;description:string|null;planned_price:number|null;sales_channel:string|null;status:string;is_accessory:boolean;deliverer_id:string|null;purchased_at:string|null};
const columns='id,sku,asin,condition,description,planned_price,sales_channel,status,is_accessory,deliverer_id,purchased_at';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const conditionTypes:Record<string,string>={'ほぼ新品':'used_like_new','非常に良い':'used_very_good','良い':'used_good','可':'used_acceptable'};
const selfChannels=['自己発送','自己発送1','自己発送2'];
// 2026-12-03：Amazonは短い時間に続けて呼ぶと 429（QuotaExceeded）を返す。何件か続けて出品・確認すると実際に半分近くが429になった。
// 429・一時的な障害（500/502/503/504・通信の失敗）は、少し待って再試行する（最大3回、1→2→4秒、Retry-Afterは10秒まで従う）。
// 本送信（write）は、Amazonが処理していない429だけ再試行する。5xx・通信の失敗は結果が分からないので、再送せずに照合へ回す（今まで通り）。
export async function amazonFetch(url:string|URL,init:RequestInit&{timeoutMs?:number}={},write=false,wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))):Promise<Response>{
 const delays=[1000,2000,4000],{timeoutMs,...rest}=init;
 for(let attempt=0;;attempt++){
  let response:Response;
  try{response=await fetch(url,{...rest,signal:AbortSignal.timeout(timeoutMs??20000)});}
  catch(e){if(write||attempt>=delays.length)throw e;await wait(delays[attempt]);continue;}
  if(!(response.status===429||(!write&&[500,502,503,504].includes(response.status)))||attempt>=delays.length)return response;
  // Retry-After は秒数と日時の両方の形がある。続けて同時に再試行しないよう、少しばらつかせる（0〜0.5秒）。
  const header=response.headers.get('retry-after')??'',seconds=Number(header),date=Date.parse(header);
  const after=header&&Number.isFinite(seconds)?seconds*1000:Number.isFinite(date)?date-Date.now():NaN;
  await response.body?.cancel().catch(()=>{});
  await wait(Math.min(10000,(after>0?after:delays[attempt])+Math.floor(Math.random()*500)));
 }
}
export function accountFor(channel:string|null):AmazonAccountId{if(channel==='FBA2'||channel==='自己発送2')return'amazon-2';if(['FBA','FBA1','自己発送','自己発送1'].includes(channel??''))return'amazon-1';throw new SafeError(422,'Amazonの販売先を選択してください。');}
export function observedSelfListing(listing:Obj|null,receipt:Obj) {
 if(!listing||listing.sku!==receipt.sku)return false;
 const summary=Array.isArray(listing.summaries)?listing.summaries.find((row:Obj)=>row.marketplaceId===marketplace):null;
 return summary?.asin===receipt.asin && !!conditionTypes[receipt.item_condition] &&
  summary?.conditionType===conditionTypes[receipt.item_condition] &&
  Array.isArray(summary.status)&&summary.status.includes('BUYABLE') &&
  Array.isArray(listing.fulfillmentAvailability)&&listing.fulfillmentAvailability.some((row:Obj)=>
   row.fulfillmentChannelCode==='DEFAULT'&&Number.isSafeInteger(row.quantity)&&row.quantity>0);
}
export const catalogBatteryDeclarations=['num_batteries','number_of_lithium_ion_cells','number_of_lithium_metal_cells','lithium_battery'];
// 2026-12-19 2625（B0CK2HQSV8）：電池の数・重量が足りず止まった。カタログに何が入っているかを事前チェックの結果に添えて、原因を見分けられるようにする（読むだけ）。
export function catalogBatteryFacts(catalog?:Obj|null):Obj{return Object.fromEntries(Object.entries(catalog?.attributes??{}).filter(([name])=>/batter|lithium|_cells$|^supplier_declared_dg_hz_regulation$|^item_weight$/.test(name)));}
// 2026-12-19 ユーザー指示：カタログに電池の数・重量が無い（または0）商品は、出品の確認画面で担当者が入れた値を送る。アプリは値を作らない。
export type BatteryDeclaration={count:number;weightGrams:number};
export function batteryDeclaration(value:unknown):BatteryDeclaration|null{
 if(value===undefined||value===null)return null;
 const {count,weightGrams}=value as Obj;
 if(!Number.isSafeInteger(count)||count<1||count>100)throw new SafeError(400,'電池の数は1〜100の整数で入力してください。');
 if(typeof weightGrams!=='number'||!Number.isFinite(weightGrams)||weightGrams<0.01||weightGrams>10000)throw new SafeError(400,'電池の重量は、電池だけの合計をグラムで入力してください。');
 return{count,weightGrams:Math.round(weightGrams*100)/100};
}
export async function savedBattery(svc:any,asin:string):Promise<BatteryDeclaration|null>{
 try{const {data}=await svc.from('amazon_battery_declarations').select('battery_count,battery_weight_g').eq('asin',asin).maybeSingle();return data?.battery_count?batteryDeclaration({count:data.battery_count,weightGrams:Number(data.battery_weight_g)}):null;}catch{return null;}
}
// 2026-12-19 ユーザー指示「例外をなくす」：値が無いまま出品の画面まで来た商品・判定から漏れてAmazonに断られた商品も、その場で自動で決める。
// 保存済みの値があればそれを返し、上書きしない。決めた値は確認画面に入り、担当者が「はい」を押すまで送らない。
export async function suggestBattery(svc:any,asin:string,loadCatalog:()=>Promise<Obj>,estimate=estimateBattery):Promise<BatteryDeclaration|null>{
 const saved=await savedBattery(svc,asin);if(saved)return saved;
 const catalog=await loadCatalog();if(catalog?.asin!==asin)throw new SafeError(409,'Amazonの商品情報のASINが一致しません。');
 const battery=await estimate(catalog);if(!battery)return null;
 const {error}=await svc.from('amazon_battery_declarations').upsert({asin,battery_count:battery.count,battery_weight_g:battery.weightGrams},{onConflict:'asin',ignoreDuplicates:true});
 return error?battery:await savedBattery(svc,asin)??battery;
}
// カタログに正しい値がある項目は変えず、無い・0の項目だけを担当者の値で補う。
export function withBattery(catalog:Obj,declared:BatteryDeclaration|null):Obj{
 if(!declared)return catalog;
 const japan=(v:Obj)=>v&&typeof v==='object'&&(!v.marketplace_id||v.marketplace_id===marketplace);
 const attributes:Obj={...catalog.attributes},numbers=(attributes.num_batteries??[]).filter(japan),packs=(attributes.battery??[]).filter(japan);
 const pack=packs.find((v:Obj)=>Array.isArray(v.cell_composition))??packs[0];
 const cell=pack?.cell_composition?.find((v:Obj)=>typeof v.value==='string')?.value;
 if(!numbers.some((v:Obj)=>v.quantity>0))attributes.num_batteries=[{quantity:declared.count,type:numbers.find((v:Obj)=>typeof v.type==='string')?.type??(['lithium_ion','lithium_polymer','lithium_metal'].includes(cell)?cell:'unknown'),marketplace_id:marketplace}];
 const declaredWeight=!(Array.isArray(pack?.weight)&&pack.weight.some((v:Obj)=>v?.value>0));
 if(declaredWeight)attributes.battery=[{...(pack??{}),weight:[{unit:'grams',value:declared.weightGrams}]}];
 // 電池の数を申告する商品で、カタログも「内蔵・同梱あり」なら、「なし」とは送らない（申告が食い違うため）。
 const included=(attributes.batteries_included??[]).some((v:Obj)=>japan(v)&&v.value===true);
 return{...catalog,attributes,declaredBatteryIncluded:included,declaredBatteryWeight:declaredWeight?declared.weightGrams:undefined};
}
export function batteryMissing(data:Obj|null):boolean{return(Array.isArray(data?.issues)?data!.issues:[]).some((v:Obj)=>v.severity==='ERROR'&&String(v.code)==='90220'&&(/電池の(数|重量)/.test(String(v.message??''))||[v.attributeName,...(Array.isArray(v.attributeNames)?v.attributeNames:[])].some((name:unknown)=>name==='num_batteries'||name==='battery')));}
export function listingBody(item:ListingItem,catalog?:Obj|null){
 if(!item.asin||!/^[0-9A-Z]{10}$/.test(item.asin)||!conditionTypes[item.condition??'']||!Number.isSafeInteger(item.planned_price)||(item.planned_price??0)<1)throw new SafeError(422,'ASIN・コンディション・予定販売価格を確認してください。');
 const attributes:Obj={merchant_suggested_asin:[{value:item.asin,marketplace_id:marketplace}],condition_type:[{value:conditionTypes[item.condition!],marketplace_id:marketplace}],purchasable_offer:[{audience:'ALL',currency:'JPY',marketplace_id:marketplace,our_price:[{schedule:[{value_with_tax:item.planned_price}]}]}],fulfillment_availability:[/^FBA/.test(item.sales_channel??'')?{fulfillment_channel_code:'AMAZON_JP'}:{fulfillment_channel_code:'DEFAULT',quantity:1}]};
 // Battery inclusion is distinct from whether the item requires batteries.
 attributes.batteries_included=[{value:catalog?.declaredBatteryIncluded===true,marketplace_id:marketplace}];
 const battery=(catalog?.attributes?.battery??[]).find((entry:Obj)=>
  (!entry.marketplace_id||entry.marketplace_id===marketplace)&&Array.isArray(entry.cell_composition)
 );
 const cellComposition=battery?.cell_composition.find((entry:Obj)=>typeof entry.value==='string'&&entry.value.trim());
 // 2026-12-03 2560：電池の重量（battery.weight）も必須だった。カタログにある重量も一緒に引き継ぐ（値は作らない）。
 const batteryWeight=Array.isArray(battery?.weight)?battery.weight.filter((entry:Obj)=>entry&&typeof entry.unit==='string'&&typeof entry.value==='number'&&Number.isFinite(entry.value)&&entry.value>0):[];
 if(cellComposition)attributes.battery=[{cell_composition:[{value:cellComposition.value}],...(batteryWeight.length?{weight:batteryWeight.map((entry:Obj)=>({unit:entry.unit,value:entry.value}))}:{}),marketplace_id:marketplace}];
 // カタログに電池の種類が無くても、担当者が入れた重量は送る（種類は作らない）。
 else if(catalog?.declaredBatteryWeight)attributes.battery=[{weight:[{unit:'grams',value:catalog.declaredBatteryWeight}],marketplace_id:marketplace}];
 // Only forward known battery requirements and dangerous-goods declarations.
 for(const name of ['batteries_required','supplier_declared_dg_hz_regulation']){const values=(catalog?.attributes?.[name]??[]).filter((v:Obj)=>(!v.marketplace_id||v.marketplace_id===marketplace)&&(name==='batteries_required'?typeof v.value==='boolean':typeof v.value==='string'));if(values.length)attributes[name]=values.map((v:Obj)=>({value:v.value,marketplace_id:marketplace}));}
 // 2026-12-03 2560（B002BAOPG2 充電器）：Amazonがリチウム電池の情報（電池の数・リチウムイオン電池の数・電力量・包装）を必須にし、
 // 事前チェックが 90220 で INVALID になった。値はカタログにある。カタログに入っている申告をそのまま引き継ぐ（アプリは値を作らない）。
 for(const name of catalogBatteryDeclarations){const values=(catalog?.attributes?.[name]??[]).filter((v:Obj)=>v&&typeof v==='object'&&!Array.isArray(v)&&(!v.marketplace_id||v.marketplace_id===marketplace));if(values.length)attributes[name]=values.map((v:Obj)=>({...structuredClone(v),marketplace_id:marketplace}));}
 if(item.description?.trim())attributes.condition_note=[{value:item.description.replace(/\\n/g,'\n'),language_tag:'ja_JP',marketplace_id:marketplace}];
 return{productType:'PRODUCT',requirements:'LISTING_OFFER_ONLY',attributes};
}
// 2026-12-02 2558（BDP-S1500）：Amazonが400で断るとき、理由は issues ではなく errors（code・message）に入る。
// 以前は issues だけを見ていたため「アカウントの権限・状態を確認してください」としか出ず、理由が分からなかった。
export function apiErrors(data:Obj|null):string[]{return(Array.isArray(data?.errors)?data!.errors:[]).slice(0,5).map((v:Obj)=>{const code=/^[\w.-]{1,80}$/.test(v?.code??'')?v.code:'ERROR';const text=[v?.message,v?.details].filter((m:unknown)=>typeof m==='string'&&m.trim()&&!/token|secret|authorization|password|Bearer|signature|X-Amz-/i.test(m)).join(' ').slice(0,450);return code+(text?'：'+text:'');});}
function issues(data:Obj|null):string[]{return(Array.isArray(data?.issues)?data!.issues:[]).filter((v:Obj)=>v.severity==='ERROR').slice(0,5).map((v:Obj)=>{const code=/^[\w.-]{1,80}$/.test(v.code??'')?v.code:'ERROR';const message=typeof v.message==='string'&&!/token|secret|authorization|password|Bearer/i.test(v.message)?v.message.slice(0,450):'';return code+(message?'：'+message:'');});}
function catalogAccoladeIssue(listing:Obj):boolean {
 return !Object.hasOwn(listing.attributes??{},'product_accolade') &&
  Array.isArray(listing.issues) && listing.issues.some((issue:Obj)=>issue.severity==='ERROR' && String(issue.code)==='100339' &&
   (issue.attributeName==='product_accolade' || issue.attributeNames?.includes?.('product_accolade')));
}
export function listingIssueMessage(listing:Obj,asin:string):string {
 const reported=issues(listing).join(' ');
 if (!catalogAccoladeIssue(listing)) return reported;
 return 'Amazonのカタログ項目「product_accolade」でエラー100339が出ています（ASIN '+asin+'）。この項目は今回の出品で送信していません。セラーセントラルで商品詳細ページの修正状況を確認してください。';
}
export function verifiedListing(listing:Obj,item:ListingItem):boolean{
 const summary=listing.summaries?.find((s:Obj)=>s.marketplaceId===marketplace);
 const attributes=listing.attributes??{},offers=(attributes.purchasable_offer??[]).filter((v:Obj)=>v.currency==='JPY'&&(!v.marketplace_id||v.marketplace_id===marketplace)&&(!v.audience||v.audience==='ALL'));
 const schedules=offers.length===1?offers[0].our_price?.[0]?.schedule:[];
 // FBA with no received stock may have no active offer yet. An in-stock FBM
 // listing must expose the effective consumer price, not just submitted attributes.
 const activePrice=/^FBA/.test(item.sales_channel??'')||effectivePrice(listing)===item.planned_price;
 return activePrice&&listing.sku===item.sku&&summary?.asin===item.asin&&summary?.conditionType===conditionTypes[item.condition??'']&&schedules?.length===1&&schedules[0].value_with_tax===item.planned_price&&!schedules[0].start_at&&!schedules[0].end_at&&(attributes.fulfillment_availability??[]).some((v:Obj)=>v.fulfillment_channel_code===(/^FBA/.test(item.sales_channel??'')?'AMAZON_JP':'DEFAULT'))&&issues(listing).length===0;
}
// Old catalog metadata can produce errors on offer-only listings despite a valid
// offer. Exempt only these exact inherited fields after Amazon validates the offer.
// 2026-12-03：以前は「エラー番号×項目名」の許可リスト（90244 variation_theme など）で見分けていたため、
// 新しい番号・項目のカタログ由来エラーが出るたびに出品が止まり、再発していた。
// 一般のルールに変える：こちらが送る項目（出品・写真）に関係せず、出品者の属性にも無く、強制措置も無いエラーだけを
// カタログ側の表示エラーとみなす。それでも完了には、出品内容の一致と、今回の内容そのままの事前チェックVALIDが要る。
export const offerAttributeNames=new Set(['merchant_suggested_asin','condition_type','purchasable_offer','fulfillment_availability','batteries_included','battery','batteries_required','supplier_declared_dg_hz_regulation','num_batteries','number_of_lithium_ion_cells','number_of_lithium_metal_cells','lithium_battery','condition_note','list_price','externally_assigned_product_identifier','skip_offer','merchant_shipping_group','main_offer_image_locator',...Array.from({length:8},(_,i)=>'other_offer_image_locator_'+(i+1)),'main_product_image_locator',...Array.from({length:8},(_,i)=>'other_product_image_locator_'+(i+1)),'swatch_product_image_locator']);
export function inheritedCatalogIssue(issue:Obj,listing:Obj):boolean {
 if(issue?.severity!=='ERROR')return false;
 const names=Array.isArray(issue.attributeNames)?issue.attributeNames:issue.attributeName!==undefined?[issue.attributeName]:[];
 // 項目名が無い・形が不正なものは判定できないので止める。
 if(!names.length||names.some((name:unknown)=>typeof name!=='string'||!/^[a-z][a-z0-9_]{0,99}$/.test(name)))return false;
 // こちらが送る項目、または出品者自身の属性に出ている項目のエラーは止める。
 if(names.some((name:string)=>offerAttributeNames.has(name)||Object.hasOwn(listing?.attributes??{},name)))return false;
 // 強制措置：欄が無いのは「なし」（2546のAmazonの応答も欄なし）。欄があれば actions が空の配列のときだけ。
 if(issue.enforcements!==undefined&&!(Array.isArray(issue.enforcements?.actions)&&issue.enforcements.actions.length===0))return false;
 return true;
}
// True when every ERROR on the listing is an inherited catalog field this offer never sends.
export function onlyInheritedCatalogIssues(listing:Obj):boolean{
 const errors=(Array.isArray(listing?.issues)?listing.issues:[]).filter((issue:Obj)=>issue.severity==='ERROR');
 return errors.length>0&&errors.every((issue:Obj)=>inheritedCatalogIssue(issue,listing));
}
// Wait (instead of failing) only shortly after submission, when the live listing already
// carries exactly this offer and Amazon validates the same offer in a fresh preview.
export const catalogWaitLimitMs=2*60*60*1000;
// 戻り値：true＝反映待ち、'stale'＝2時間を過ぎてもまだ反映されていない（エラーにせず確認を促す）、false＝止める。
export async function catalogOnlyWait(listing:Obj,item:ListingItem,api:{put:(sku:string,body:Obj,preview:boolean)=>Promise<Obj|null>},receipt:Obj,now=Date.now()):Promise<boolean|'stale'>{
 if(!onlyInheritedCatalogIssues(listing))return false;
 const started=Date.parse(receipt?.created_at);
 if(!Number.isFinite(started)||now<started)return false;
 // 2026-12-03：以前は2時間を過ぎるとエラーにしていた。Amazonの反映が遅いだけでも止まるので、値が食い違っていなければ確認待ちとして知らせる（完了にはしない）。
 const stale=now-started>catalogWaitLimitMs;
 const summary=listing.summaries?.find((s:Obj)=>s.marketplaceId===marketplace),a=listing.attributes??{};
 // 価格の情報は全部を見る。返っているのに、日本・JPY・ALL の1件に絞れなければ「違う」とみなす（Codex指摘）。
 const rawOffers=Array.isArray(a.purchasable_offer)?a.purchasable_offer:a.purchasable_offer===undefined?[]:null;
 const offers=(rawOffers??[]).filter((o:Obj)=>o.currency==='JPY'&&o.audience==='ALL'&&o.marketplace_id===marketplace);
 const offerMismatch=rawOffers===null||rawOffers.length>0&&(rawOffers.length!==1||offers.length!==1||offers[0].our_price?.length!==1||!Array.isArray(offers[0].our_price[0].schedule));
 const schedules=!offerMismatch&&offers.length===1?offers[0].our_price[0].schedule:null;
 const channel=/^FBA/.test(item.sales_channel??'')?'AMAZON_JP':'DEFAULT',availability=Array.isArray(a.fulfillment_availability)?a.fulfillment_availability:a.fulfillment_availability===undefined?[]:null;
 // 2026-12-03 2546（B07XLQ9J2G、90244 variation_theme）：送信16秒後の確認では、カタログ側のエラーだけが先に返り、
 // 出品内容（ASIN・コンディション・価格・配送方式）はまだ反映されていなかった。8分後には一致し事前チェックもVALIDだった。
 // 出ている値が1つでも違えば今までどおり止める。まだ出ていない値があるときだけ、2時間の範囲で反映待ちにする。
 if(listing.sku!==item.sku||summary?.asin&&summary.asin!==item.asin||summary?.conditionType&&summary.conditionType!==conditionTypes[item.condition??'']||
  offerMismatch||
  schedules&&(schedules.length!==1||schedules[0].value_with_tax!==item.planned_price||schedules[0].start_at||schedules[0].end_at)||
  availability===null||availability.length&&!availability.some((v:Obj)=>v.fulfillment_channel_code===channel))return false;
 if(!summary?.asin||!summary?.conditionType||!schedules||!availability.length)return stale?'stale':true;
 const preview=await api.put(item.sku,listingBody(item,{attributes:a}),true);
 if(!(!!preview&&preview.status==='VALID'&&issues(preview).length===0&&preview.sku===item.sku))return false;
 return stale?'stale':true;
}
const catalogFieldNames:Record<string,string>={model_name:'型番',customer_package_type:'梱包の種類',variation_theme:'バリエーション',product_accolade:'受賞表示'};
export function inheritedCatalogNote(listing:Obj):string{
 const names=[...new Set((listing.issues??[]).filter((issue:Obj)=>issue.severity==='ERROR').flatMap((issue:Obj)=>Array.isArray(issue.attributeNames)?issue.attributeNames:[issue.attributeName]).filter(Boolean).map((name:string)=>catalogFieldNames[name]??name))];
 return 'Amazonのカタログ側の項目（'+names.join('・')+'）にエラー表示がありますが、今回の出品では送っていない項目です。出品の反映を待って再確認します（出品から2時間を過ぎても残る場合はエラーとして知らせます）。';
}
export function hasRecordedCanonicalModel(listing:Obj,r:Obj,item:ListingItem):boolean{
 let note=r.note;if(typeof note==='string'&&note.startsWith('AmazonASIN再検証:')){try{note=JSON.parse(note.slice('AmazonASIN再検証:'.length)).previousNote;}catch{return false;}}
 if(typeof note!=='string'||!note.startsWith('Amazon型番補正:'))return false;
 let audit:Obj;try{audit=JSON.parse(note.slice('Amazon型番補正:'.length));}catch{return false;}
 if(audit.state!=='accepted'||audit.sku!==r.sku||audit.asin!==r.asin||audit.attribute!=='model_name'||!audit.submissionId||typeof audit.value!=='string')return false;
 const own=listing.attributes?.model_name;
 if(!Array.isArray(own)||own.length!==1||own[0].value!==audit.value||own[0].marketplace_id!==marketplace)return false;
 const errors=(listing.issues??[]).filter((issue:Obj)=>issue.severity==='ERROR');
 const withoutOwn={...listing,attributes:{...listing.attributes}};delete withoutOwn.attributes.model_name;
 if(errors.length!==1||String(errors[0].code)!=='100095'||!inheritedCatalogIssue(errors[0],withoutOwn))return false;
 return verifiedListing({...listing,issues:listing.issues.filter((issue:Obj)=>issue!==errors[0])},item);
}
export async function validateRegisteredOffer(listing:Obj|null,item:ListingItem,api:{put:(sku:string,body:Obj,preview:boolean)=>Promise<Obj|null>},receipt?:Obj|null):Promise<Obj|null>{
 const correctedModel=!!listing&&!!receipt&&hasRecordedCanonicalModel(listing,receipt,item);
 if(!listing||!Array.isArray(listing.issues)||!correctedModel&&!listing.issues.some((issue:Obj)=>inheritedCatalogIssue(issue,listing)))return listing;
 const candidate={...listing,issues:listing.issues.filter((issue:Obj)=>!inheritedCatalogIssue(issue,listing)&&!(correctedModel&&String(issue.code)==='100095'&&issue.severity==='ERROR'))};
 const summary=listing.summaries?.find((s:Obj)=>s.marketplaceId===marketplace);
 const fbaBeforeReceipt=/^FBA/.test(item.sales_channel??'')&&Array.isArray(listing.offers)&&listing.offers.length===0&&
  Array.isArray(summary?.status)&&summary.status.includes('DISCOVERABLE')&&!summary.status.includes('BUYABLE')&&
  (listing.fulfillmentAvailability??[]).every((row:Obj)=>!row.quantity);
 // No live offer/price exists before FBA inventory is received. The submitted
 // JPY price and FBA channel must still match, and Amazon must validate this offer.
 if(!verifiedListing(candidate,item)||effectivePrice(listing)!==item.planned_price&&!fbaBeforeReceipt||
   !Array.isArray(summary?.status)||!summary.status.some((status:string)=>['DISCOVERABLE','BUYABLE'].includes(status)))return listing;
 const payload=listingBody(item,{attributes:listing.attributes});
 const preview=await api.put(item.sku,payload,true);
 // 2026-12-03 Codexと合意：カタログ側のエラーを外して完了にするのは、今回の内容そのままの事前チェックが VALID・エラー0件・SKU一致のときだけ（ACCEPTED やSKUなしは通さない）。
 if(!preview||preview.status!=='VALID'||issues(preview).length||preview.sku!==item.sku)return listing;
 return candidate;
}
export function effectivePrice(listing:Obj):number|null{
 const offers=(listing.offers??[]).filter((v:Obj)=>v.marketplaceId===marketplace&&v.offerType==='B2C'&&v.price?.currencyCode==='JPY');
 if(offers.length!==1)return null;
 // Amazon Money.amount is a Decimal and can be returned as "390.0".
 const raw=offers[0].price.amount,value=typeof raw==='number'?raw:typeof raw==='string'&&/^\d+(?:\.0+)?$/.test(raw)?Number(raw):NaN;
 return Number.isSafeInteger(value)&&value>0?value:null;
}
export function receiptPricePatch(listing:Obj,price:number){
 const values=structuredClone(listing.attributes?.purchasable_offer??[]),indexes=values.map((v:Obj,i:number)=>({v,i})).filter(({v}:{v:Obj})=>v.currency==='JPY'&&v.marketplace_id===marketplace&&v.audience==='ALL');
 const offer=indexes.length===1?indexes[0].v:null,schedules=offer?.our_price?.length===1?offer.our_price[0].schedule:null;
 const type=listing.summaries?.find((v:Obj)=>v.marketplaceId===marketplace)?.productType;
 if(!Number.isSafeInteger(price)||price<1||!offer||schedules?.length!==1||schedules[0].start_at||schedules[0].end_at||typeof type!=='string'||!/^[A-Z][A-Z0-9_]{0,199}$/.test(type))throw new SafeError(409,'既存SKUの通常価格を一意に確認できません。');
 schedules[0].value_with_tax=price;
 return{productType:type,patches:[{op:'replace',path:'/attributes/purchasable_offer',value:values}]};
}
export function offerImages(urls:string[]):Obj{
 if(!urls.length||urls.length>6||urls.some(url=>!url.startsWith('https://')))throw new SafeError(422,'商品写真を1〜6枚で確認してください。');
 return Object.fromEntries(urls.map((url,index)=>[index?'other_offer_image_locator_'+index:'main_offer_image_locator',[{media_location:url,marketplace_id:marketplace}]]));
}
export function verifiedImages(listing:Obj,images:Obj):boolean{
 const identity=(url:unknown)=>{try{const value=new URL(String(url));return value.origin+value.pathname;}catch{return '';}};
 // Amazon can normalize an offer image locator to a product image locator.
 // Match the submitted source and slot, never the catalog summary thumbnail.
 const values=(name:string)=>[...(listing.attributes?.[name]??[]),...(listing.attributes?.[name.replace('_offer_','_product_')]??[])];
 return Object.entries(images).every(([name,expected])=>values(name).some((v:Obj)=>v.marketplace_id===marketplace&&identity(v.media_location)===identity(expected[0].media_location)))&&Array.from({length:5},(_,i)=>'other_offer_image_locator_'+(i+1)).every(name=>images[name]||!values(name).some((v:Obj)=>v.marketplace_id===marketplace));
}
export function imagePatches(images:Obj,listing:Obj){return[...Object.entries(images).map(([name,value])=>({op:'replace',path:'/attributes/'+name,value})),...Array.from({length:5},(_,i)=>'other_offer_image_locator_'+(i+1)).filter(name=>!images[name]&&(listing.attributes?.[name]??[]).some((v:Obj)=>v.marketplace_id===marketplace)).map(name=>({op:'delete',path:'/attributes/'+name,value:[{marketplace_id:marketplace}]}))];}
export function photoProductType(listing:Obj){const type=listing.summaries?.find((v:Obj)=>v.marketplaceId===marketplace)?.productType;return typeof type==='string'&&/^[A-Z][A-Z0-9_]{0,199}$/.test(type)?type:'PRODUCT';}
function imageProgress(listing:Obj|null,images:Obj){const count=Object.keys(images).filter(name=>(listing?.attributes?.[name]??[]).some((value:Obj)=>value.marketplace_id===marketplace&&value.media_location)).length;return '（写真 '+count+'/'+Object.keys(images).length+'枚を確認）';}
async function approvedImages(sb:any,svc:any,itemId:string,selected:unknown):Promise<{images:Obj;photoIds:string[]}>{
 const {data:list,error:listError}=await sb.functions.invoke('delivery-photo-drive',{body:{itemId,action:'list',purpose:'product'}});
 const allowed=Array.isArray(list?.photos)?list.photos.map((p:Obj)=>p.id):[];
 const ids=selected===undefined?allowed.slice(0,6):selected;
 if(listError||!Array.isArray(ids)||!ids.length||ids.length>6||new Set(ids).size!==ids.length||ids.some((id:unknown)=>!uuid(id)||!allowed.includes(id)))throw new SafeError(409,'出品する商品写真を1〜6枚で選択してください。');
 const {data:photos,error}=await svc.from('item_photos').select('id,storage_path,photo_kind').in('id',ids);
 if(error||!photos||ids.some((id:string)=>!photos.some((p:Obj)=>p.id===id&&(p.photo_kind??'product')==='product')))throw new SafeError(503,'商品写真の保存先を確認できません。');
 const paths=ids.map((id:string)=>photos.find((p:Obj)=>p.id===id)!.storage_path);
 const {data:signed,error:signError}=await svc.storage.from('item-photos').createSignedUrls(paths,604800);
 if(signError||!signed||signed.length!==paths.length||signed.some((p:Obj)=>!p.signedUrl))throw new SafeError(503,'Amazon用の商品写真を準備できません。');
 return{images:offerImages(signed.map((p:Obj)=>p.signedUrl)),photoIds:ids};
}
function verificationNote(listing:Obj):string{
 const s=listing.summaries?.find((v:Obj)=>v.marketplaceId===marketplace),a=listing.attributes??{};
 const prices=(a.purchasable_offer??[]).flatMap((o:Obj)=>(o.our_price??[]).flatMap((p:Obj)=>(p.schedule??[]).map((v:Obj)=>v.value_with_tax))).filter((v:unknown)=>typeof v==='number'&&Number.isFinite(v));
 const price=prices.length?'¥'+prices.join(' / ¥'):'未取得',condition=Object.entries(conditionTypes).find(([,value])=>value===s?.conditionType)?.[0]??'未取得';
 const channels=(a.fulfillment_availability??[]).map((v:Obj)=>v.fulfillment_channel_code).filter((v:unknown)=>v==='AMAZON_JP'||v==='DEFAULT');
 return 'Amazonの反映を確認中です（ASIN '+(/^[A-Z0-9]{10}$/.test(s?.asin??'')?s!.asin:'未取得')+'、コンディション '+condition+'、送信価格 '+price+'、販売価格 '+(effectivePrice(listing)===null?'未反映':'¥'+effectivePrice(listing))+'、配送 '+(channels.join('/')||'未取得')+'）。再度、登録結果を確認してください。';
}
function sameItem(a:ListingItem,b:ListingItem){return['sku','asin','condition','description','planned_price','sales_channel','status'].every(k=>a[k as keyof ListingItem]===b[k as keyof ListingItem]);}
// followed_price: price-follow later moved the Amazon offer to the current planned price (original r.price is kept).
export function sameReceiptContent(item:ListingItem,r:Obj){return r.asin===item.asin&&r.sales_channel===item.sales_channel&&(r.followed_price??r.price)===item.planned_price&&r.item_condition===item.condition&&r.description===(item.description??'');}
async function photoFingerprint(images:Obj){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(Object.entries(images).map(([key,value])=>[key,new URL(value[0].media_location).pathname])))))).map(v=>v.toString(16).padStart(2,'0')).join('');}
// 2026-12-09（通信量の削減）：写真の特徴を app.item_photo_signatures に残し、次の照合では原寸の写真を読み直さない。
// 鍵は「保存場所＋ファイルの版」。同じ場所に上書きされたら版が変わるので、古い特徴は使わない。版が分からない写真は残さない（今までどおり毎回読む）。
export async function photoSignatureKeys(svc:any,paths:(string|null)[]):Promise<(string|null)[]>{
 const wanted=[...new Set(paths.filter((p):p is string=>typeof p==='string'&&p.length>0))];
 if(!wanted.length||wanted.length>12)return paths.map(()=>null);
 try{const {data,error}=await svc.rpc('item_photo_object_versions',{p_paths:wanted});if(error||!Array.isArray(data))return paths.map(()=>null);
  const versions=new Map(data.filter((row:Obj)=>typeof row?.storage_path==='string'&&typeof row?.object_version==='string'&&row.object_version.replace(/:/g,'').length>0).map((row:Obj)=>[row.storage_path,row.object_version]));
  return paths.map(p=>p&&versions.has(p)?p+'#'+versions.get(p):null);}
 catch{return paths.map(()=>null);}
}
export function signatureStore(svc:any):SignatureStore{return{
 async get(key){const {data,error}=await svc.from('item_photo_signatures').select('ratio,pixels').eq('photo_key',key).maybeSingle();return error||!data?null:{ratio:Number(data.ratio),pixels:(data.pixels??[]).map(Number)};},
 async put(key,value){await svc.from('item_photo_signatures').upsert({photo_key:key,ratio:value.ratio,pixels:value.pixels},{onConflict:'photo_key',ignoreDuplicates:true});},
};}
export async function reconcileReceipt(svc:any,input:Obj,connect=amazon){
 if(!uuid(input.itemId)||!uuid(input.requestId))throw new SafeError(400,'受付履歴を指定してください。');
 const {data:r,error:receiptError}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',input.requestId).eq('item_id',input.itemId).maybeSingle();
 if(receiptError||!r||!['accepted','uncertain','verified','submitting'].includes(r.state))throw new SafeError(409,'有効な出品受付がありません。');
 const {data:item,error:itemError}=await svc.from('items').select(columns).eq('id',r.item_id).single();
 if(itemError||!item||item.sku!==input.expectedSku||input.expectedPrice!==item.planned_price||!sameReceiptContent(item,r)||!['商品登録前','出品中'].includes(item.status))throw new SafeError(409,'確認対象の出品内容が変更されています。出品画面を開き直してください。');
 if(item.sku!==r.sku){const {data:alias,error}=await svc.from('item_sku_aliases').select('item_id').eq('sku',r.sku).maybeSingle();if(error||alias?.item_id!==item.id)throw new SafeError(409,'Amazon登録SKUと同じ商品の旧SKUを照合できません。');}
 const {data:approved,error:approvalError}=await svc.rpc('listing_photos_approved',{p_item_id:item.id});
 if(approvalError||approved!==true)throw new SafeError(409,'管理アプリで商品写真の承認が必要です。');
 const api=await connect(accountFor(r.sales_channel));if(api.sellerId!==r.seller_id)throw new SafeError(409,'受付時の出品者が一致しません。');
 const target={...item,sku:r.sku} as ListingItem;
 let remote=await api.get(r.sku);
 const waiting=(note:string,state='accepted',offerVerified=false)=>({verified:false,state,note,requestId:r.request_id,workCompletedOn:r.work_completed_on,...(offerVerified?{offerVerified:true}:{})});
 const missingRetry=!remote&&r.recovery_count===0&&Date.now()-Date.parse(r.created_at)>600000;
 if(!remote&&!input.recoverMissing)return waiting('AmazonにこのSKUが見つかりません。同じSKUで出品を再確認できます。',missingRetry?'retryable':'accepted');
 const {data:photos,error:photoError}=await svc.from('item_photos').select('id,storage_path').eq('item_id',item.id).eq('photo_kind','product').order('sort_order').order('created_at');
 if(photoError||!photos?.length)throw new SafeError(409,'承認済みの商品写真を確認できません。');
 let ids:string[]=r.photo_ids?.length?r.photo_ids:Array.isArray(input.photoIds)&&input.photoIds.length?input.photoIds:photos.slice(0,6).map((p:Obj)=>p.id);
 if(!ids.length||ids.length>6||new Set(ids).size!==ids.length||ids.some(id=>!photos.some((p:Obj)=>p.id===id)))throw new SafeError(409,'受付時の商品写真を確認できません。');
 const {data:signed,error:signError}=await svc.storage.from('item-photos').createSignedUrls(ids.map(id=>photos.find((p:Obj)=>p.id===id).storage_path),604800);
 if(signError||signed?.length!==ids.length||signed.some((p:Obj)=>!p.signedUrl))throw new SafeError(503,'写真の照合を準備できません。');
 let images=offerImages(signed.map((p:Obj)=>p.signedUrl));
 if(!remote){
  if(!missingRetry)return waiting('Amazonの登録結果を確認中です。再送せず結果を確認しています。');
  const catalog=await api.catalog(r.asin);if(catalog.asin!==r.asin)throw new SafeError(409,'ASINが一致しません。');
  const payload=listingBody(target,withBattery(catalog,await savedBattery(svc,r.asin)));Object.assign(payload.attributes,images);
  const preview=await api.put(r.sku,payload,true);if(!['VALID','ACCEPTED'].includes(preview?.status??'')||issues(preview).length)throw new SafeError(422,'Amazonが出品内容を受け付けませんでした。'+issues(preview).join(' '));
  const {data:latest,error}=await svc.from('items').select(columns).eq('id',item.id).single();if(error||!latest||!sameItem(item,latest))throw new SafeError(409,'商品情報が変更されています。');
  const {data:reserved,error:reserveError}=await svc.from('amazon_listing_submissions').update({recovery_count:1,recovery_at:new Date().toISOString(),photo_ids:ids,photo_submitted_at:new Date().toISOString(),photo_submitted_fingerprint:await photoFingerprint(images)}).eq('request_id',r.request_id).eq('recovery_count',0).eq('state',r.state).select('request_id').maybeSingle();
  if(reserveError||!reserved)return waiting('同じSKUの回復処理を確認中です。');
  try{const result=await api.put(r.sku,payload);if(result?.status!=='ACCEPTED'||issues(result).length)throw new SafeError(422,'Amazonが出品を受け付けませんでした。'+issues(result).join(' '));const {error}=await svc.from('amazon_listing_submissions').update({state:'accepted',recovery_submission_id:result.submissionId??null,note:'既存SKUの登録を回復・結果を確認中'}).eq('request_id',r.request_id);if(error)throw new SafeError(503,'回復結果を保存できません。再送せず確認してください。');}
  catch(e){await svc.from('amazon_listing_submissions').update({state:e instanceof SafeError&&e.status<500?'failed':'uncertain',note:e instanceof SafeError?e.message:'同じSKUの回復結果を確認中です。再送しません。'}).eq('request_id',r.request_id);throw e;}
  remote=await api.get(r.sku);
 }
 if(!remote)return waiting('同じSKUでAmazonに送信済みです。登録結果を確認中です。');
 // カタログ側とみなして止めなかったエラーは、登録確認のときに受付へ記録する（後から確認できるように）。
 const suppressedCatalogIssues=(Array.isArray(remote.issues)?remote.issues:[]).filter((issue:Obj)=>inheritedCatalogIssue(issue,remote!)).slice(0,20).map((issue:Obj)=>({code:String(issue.code??''),attributeNames:issue.attributeNames??[issue.attributeName].filter(Boolean),message:typeof issue.message==='string'&&!/token|secret|authorization|password|Bearer/i.test(issue.message)?issue.message.slice(0,300):''}));
 remote=(await validateRegisteredOffer(remote,target,api,r))!;
 // 2026-12-02 2480（B07NPV21ZF）：出品直後は、送っていないカタログ項目（型番など）のエラーだけが残り、
 // Amazonの反映前で価格・事前チェックがまだ照合できないことがある。その場合はエラーで止めず、反映待ちにする。
 const catalogWait=issues(remote).length?await catalogOnlyWait(remote,target,api,r):false;
 if(catalogWait==='stale')return waiting('Amazonのカタログ側の項目にエラー表示があり、出品から2時間を過ぎてもAmazonの反映が確認できません（こちらが送った内容は事前チェックを通っています）。セラーセントラルで出品の状態を確認してください。','accepted');
 if(catalogWait)return waiting(inheritedCatalogNote(remote));
 if(issues(remote).length)throw new SafeError(422,'Amazonの商品登録にエラーがあります。'+listingIssueMessage(remote,r.asin));
 if(!verifiedListing(remote,target))return waiting(verificationNote(remote));
 // Offer-only registration never writes or repairs Amazon catalog model/variation facts.
 let fingerprint=await photoFingerprint(images),photosVerified=verifiedImages(remote,images)||r.photo_fingerprint===fingerprint&&!!r.photos_verified_at&&Date.now()-Date.parse(r.photos_verified_at)<600000;
 let photoCheckUnavailable=false;
 if(!photosVerified){const result=await verifyAmazonPhotoCopies(remote,images,!r.photo_ids?.length,fetch,signatureStore(svc),await photoSignatureKeys(svc,ids.map(id=>photos.find((p:Obj)=>p.id===id)?.storage_path??null)));photosVerified=result.verified;photoCheckUnavailable=!!result.unavailable;if(result.verified&&result.order.some((n,i)=>n!==i)){ids=result.order.map(n=>ids[n]);images=offerImages(result.order.map(n=>signed[n].signedUrl));fingerprint=await photoFingerprint(images);}}
 if(!photosVerified){
  // 2026-12-03：写真の再送で結果が分からないまま予約（pending:）が残ると、二度と再送できず「再確認待ち」から抜けられなかった。
  // 30分たっても照合できない予約は、Amazonの写真を読み直した上で（上の照合で一致しなかった）、もう一度送れるようにする。写真は置き換えなので二重送信の害はない。
  const stalePending=typeof r.photo_submission_id==='string'&&r.photo_submission_id.startsWith('pending:')&&!!r.photo_submitted_at&&Date.now()-Date.parse(r.photo_submitted_at)>1800000;
  // 写真を読めなかっただけ（一時的な障害）のときは、写真が違うとは限らないので送り直さず、次の確認を待つ。
  if(photoCheckUnavailable)return waiting('Amazonへの商品登録は確認済みです。商品写真の照合を一時的に行えないため、少し待って再確認します。','accepted',true);
  const canRepair=(!r.photo_submission_id||stalePending)&&(!r.photo_submitted_at||Date.now()-Date.parse(r.photo_submitted_at)>600000);
  if((input.recoverMissing||input.repairPhotos)&&canRepair){
   const preview=await api.patchImages(r.sku,images,remote,true);if(!['VALID','ACCEPTED'].includes(preview?.status??'')||issues(preview).length)throw new SafeError(422,'Amazonが商品写真を受け付けませんでした。'+issues(preview).join(' '));
   const {data:latest,error:latestError}=await svc.from('items').select(columns).eq('id',item.id).single();if(latestError||!latest||!sameItem(item,latest))throw new SafeError(409,'写真の送信前に商品情報が変更されています。');
   const reservation='pending:'+crypto.randomUUID();
   const reserveQuery=svc.from('amazon_listing_submissions').update({photo_ids:ids,photo_submitted_at:new Date().toISOString(),photo_submitted_fingerprint:fingerprint,photo_submission_id:reservation}).eq('request_id',r.request_id).eq('state',r.state);
   const {data:reserved,error}=await(stalePending?reserveQuery.eq('photo_submission_id',r.photo_submission_id):reserveQuery.is('photo_submission_id',null)).select('request_id').maybeSingle();
   if(error||!reserved)return waiting('商品写真の送信結果を確認中です。');
   // Amazonが混み合って受け付けなかった（429）ときは、送っていないので予約を外す（30分待たずに次の確認で送り直せる）。
   let result:Obj|null;
   try{result=await api.patchImages(r.sku,images,remote);}
   catch(e){if(e instanceof SafeError&&e.status===429)await svc.from('amazon_listing_submissions').update({photo_submission_id:r.photo_submission_id??null,photo_submitted_at:r.photo_submitted_at??null,photo_submitted_fingerprint:r.photo_submitted_fingerprint??null}).eq('request_id',r.request_id).eq('photo_submission_id',reservation);throw e;}
   if(result?.status!=='ACCEPTED'||issues(result).length)throw new SafeError(422,'Amazonが商品写真を受け付けませんでした。'+issues(result).join(' '));
   const {error:saveError}=await svc.from('amazon_listing_submissions').update({photo_submission_id:result.submissionId??'accepted:'+reservation}).eq('request_id',r.request_id).eq('photo_submission_id',reservation);
   if(saveError)throw new SafeError(503,'写真の受付結果を保存できません。再送せず確認してください。');
   return waiting('Amazonに商品写真を送信済みです。取り込みを確認中です。','accepted',true);
  }
  if(canRepair)return waiting('Amazonへの商品登録は確認済みです。同じSKUで写真の反映を再確認できます。','retryable',true);
  // The offer itself is registered; Amazon ingests offer photos asynchronously (often hours).
  return waiting('Amazonに送信済みです。商品写真の取り込みを確認中です。','accepted',true);
 }
 const {data:latest,error:latestError}=await svc.from('items').select(columns).eq('id',item.id).single();if(latestError||!latest||!sameItem(item,latest))throw new SafeError(409,'Amazon確認中に商品情報が変更されています。');
 const now=new Date().toISOString();const {error:saveError}=await svc.from('amazon_listing_submissions').update({state:'verified',...(r.verified_at?{}:{verified_at:now}),...(suppressedCatalogIssues.length?{suppressed_catalog_issues:suppressedCatalogIssues}:{}),photo_ids:ids,photo_fingerprint:fingerprint,photos_verified_at:now}).eq('request_id',r.request_id).in('state',['accepted','uncertain','submitting','verified']);
 if(saveError)throw new SafeError(503,'登録確認を保存できません。');
 // FBA registration and inbound completion are separate workflow steps.
 // Verifying the offer and its photographs must not complete FBA delivery work.
 if(/^FBA/.test(item.sales_channel??''))return{verified:true,state:'verified',verifiedAt:r.verified_at??now,note:'Amazonへの商品登録を確認しました。FBA納品手続きが完了するまでは商品登録前です。',requestId:r.request_id,workCompletedOn:r.work_completed_on};
 const {error:completeError}=await svc.rpc('complete_verified_amazon_listing',{p_request_id:r.request_id,p_expected_sku:item.sku});
 if(completeError)throw new SafeError(409,'Amazon登録は確認済みですが、アプリへの反映に失敗しました。再度結果を確認してください。');
 return{verified:true,state:'verified',verifiedAt:r.verified_at??now,note:'Amazonへの登録を確認しました。',requestId:r.request_id,workCompletedOn:r.work_completed_on};
}
// 2026-12-03：出品の登録確認は、これまで出品画面を開いている間だけ進んだ（画面を閉じる・別のタブにすると「確認中」のまま）。
// 定期処理から、確認中の受付を1件ずつ、画面と同じ照合（reconcileReceipt）にかける。Amazonへの出品・写真の送信はしない（登録状況の読み取りと、送信しない事前チェックだけ）。
// 呼ぶ間隔は定期処理側で受付ごとに制限する（auto_checked_at）。
// 照合でエラーになっても受付の状態は変えない（画面を開いたときに同じエラーが出る）。
// 2026-12-09 2560・2571：Amazonが出品を断る理由（出品制限18503など）を受付のメモに残し、納品プラン作成で理由を出せるようにする。状態は変えない。
const rejectionPrefix='Amazonの商品登録にエラーがあります。';
export async function recordRejection(svc:any,requestId:string,e:unknown){
 if(!(e instanceof SafeError)||e.status!==422||!e.message.startsWith(rejectionPrefix))return false;
 const note=(e.message.slice(rejectionPrefix.length).trim()||e.message).slice(0,300);
 // 上書きしてよいのは、空・待ちの定型文・前に残した拒否理由（「コード：理由」）だけ。照合用のメモ（価格補正・ASIN・モデル確認など）は残す。
 const {error}=await svc.from('amazon_listing_submissions').update({note})
  .eq('request_id',requestId).in('state',['accepted','uncertain','submitting'])
  .or('note.is.null,note.eq."",note.eq.Amazon受付済み・登録結果を確認中,note.match."^[A-Za-z0-9_.-]{1,80}(：|$)"');
 if(error)console.error('amazon-listing-submit: rejection note not saved',requestId,error.message);
 return !error;
}
export async function reconcilePending(svc:any,requestId:string,connect=amazon){
 const {data:r,error}=await svc.from('amazon_listing_submissions').select('request_id,item_id,state').eq('request_id',requestId).maybeSingle();
 if(error||!r||!['accepted','uncertain','submitting'].includes(r.state))return{requestId,result:'skip'};
 const {data:item,error:itemError}=await svc.from('items').select(columns).eq('id',r.item_id).single();
 if(itemError||!item)return{requestId,result:'skip'};
 try{const result=await reconcileReceipt(svc,{itemId:item.id,requestId,expectedSku:item.sku,expectedPrice:item.planned_price},connect);return{requestId,result:result.verified?'verified':'waiting',state:result.state};}
 catch(e){
  await recordRejection(svc,requestId,e).catch(error=>console.error('amazon-listing-submit: rejection note not saved',requestId,error instanceof Error?error.message:String(error)));
  return{requestId,result:'error',status:e instanceof SafeError||e instanceof AmazonAccountError?e.status:502,note:e instanceof SafeError||e instanceof AmazonAccountError?e.message:'Amazonの照合に失敗しました。'};}
}
async function amazon(id:AmazonAccountId){
 const credentials=amazonCredentials(id),expected=listingSellerIds[id];if(!expected||credentials.sellerId!==expected)throw new SafeError(503,'販売先とAmazon出品者IDの設定が一致しません。');
 const r=await amazonFetch('https://api.amazon.com/auth/o2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:credentials.clientId,client_secret:credentials.clientSecret,refresh_token:credentials.refreshToken}),timeoutMs:15000});
 const token=await r.json().catch(()=>null);if(!r.ok||!token?.access_token)throw new SafeError(502,'Amazonの認証に失敗しました。');
 const path='/listings/2021-08-01/items/'+encodeURIComponent(credentials.sellerId)+'/';
 async function inspectFba(sku:string){
  const params=new URLSearchParams({granularityType:'Marketplace',granularityId:marketplace,marketplaceIds:marketplace,sellerSkus:sku,details:'false'});
  const response=await amazonFetch(endpoint+'/fba/inventory/v1/summaries?'+params,{headers:{'x-amz-access-token':token.access_token,'user-agent':'BussanDelivery/1.0'},timeoutMs:15000});
  const result=await response.json().catch(()=>null);
  return{httpStatus:response.status,rows:(result?.payload?.inventorySummaries??[]).filter((v:Obj)=>v.sellerSku===sku).map((v:Obj)=>({sku:v.sellerSku,asin:v.asin,fnSku:v.fnSku,condition:v.condition,totalQuantity:v.totalQuantity,lastUpdatedTime:v.lastUpdatedTime})),errorCodes:(result?.errors??[]).map((v:Obj)=>v.code)};
 }
 async function feedCall(path:string,body?:Obj){
  const r=await amazonFetch(endpoint+'/feeds/2021-06-30/'+path,{method:body?'POST':'GET',headers:{'x-amz-access-token':token.access_token,'content-type':'application/json','user-agent':'BussanDelivery/1.0'},body:body?JSON.stringify(body):undefined,timeoutMs:15000},!!body);
  const data=await r.json().catch(()=>null);if(!r.ok||!data)throw new SafeError(502,'Amazon価格フィードAPIの確認に失敗しました（HTTP '+r.status+'）。');return data as Obj;
 }
 function documentUrl(value:unknown){const u=new URL(String(value));if(u.protocol!=='https:'||!/(^|\.)amazonaws\.com(?:\.cn)?$/.test(u.hostname))throw new SafeError(502,'Amazonのフィード保存先を確認できません。');return u.href;}
 async function submitPriceFeed(sku:string,patch:Obj){
  const contentType='application/json; charset=UTF-8',doc=await feedCall('documents',{contentType});
  const body={header:{sellerId:credentials.sellerId,version:'2.0',issueLocale:'ja_JP'},messages:[{messageId:1,sku,operationType:'PATCH',productType:patch.productType,patches:patch.patches}]};
  const upload=await fetch(documentUrl(doc.url),{method:'PUT',headers:{'content-type':contentType},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if(!upload.ok)throw new SafeError(502,'価格フィードのアップロードに失敗しました。');
  const result=await feedCall('feeds',{feedType:'JSON_LISTINGS_FEED',marketplaceIds:[marketplace],inputFeedDocumentId:doc.feedDocumentId});
  if(typeof result.feedId!=='string')throw new SafeError(502,'価格フィードの受付結果を確認できません。');return{status:'ACCEPTED',feedId:result.feedId};
 }
 async function priceFeedStatus(feedId:string){
  const feed=await feedCall('feeds/'+encodeURIComponent(feedId));
  if(feed.feedType!=='JSON_LISTINGS_FEED'||feed.marketplaceIds?.length!==1||feed.marketplaceIds[0]!==marketplace)throw new SafeError(409,'価格フィードの対象が一致しません。');
  let report:Obj|undefined;
  if(feed.resultFeedDocumentId){const doc=await feedCall('documents/'+encodeURIComponent(feed.resultFeedDocumentId)),r=await fetch(documentUrl(doc.url),{signal:AbortSignal.timeout(15000)});if(!r.ok||!r.body)throw new SafeError(502,'価格フィードの処理結果を取得できません。');const stream=doc.compressionAlgorithm==='GZIP'?r.body.pipeThrough(new DecompressionStream('gzip')):r.body;const data=await new Response(stream).json();report={summary:data.summary,issues:(data.issues??[]).slice(0,10)};}
  return{feedId,processingStatus:feed.processingStatus,report};
 }
 async function diagnosePrice(sku:string,asin:string,condition:string){
  const read=async(path:string,params:URLSearchParams)=>{const r=await amazonFetch(endpoint+path+'?'+params,{headers:{'x-amz-access-token':token.access_token,'user-agent':'BussanDelivery/1.0'},timeoutMs:15000});const data=await r.json().catch(()=>null);return{httpStatus:r.status,data};};
  const [own,offers,restrictions]=await Promise.all([read('/products/pricing/v0/price',new URLSearchParams({MarketplaceId:marketplace,ItemType:'Sku',Skus:sku})),read('/products/pricing/v0/listings/'+encodeURIComponent(sku)+'/offers',new URLSearchParams({MarketplaceId:marketplace,ItemCondition:'Used',CustomerType:'Consumer'})),read('/listings/2021-08-01/restrictions',new URLSearchParams({asin,sellerId:credentials.sellerId,marketplaceIds:marketplace,conditionType:conditionTypes[condition],reasonLocale:'ja_JP'}))]);
  return{ownPrice:{httpStatus:own.httpStatus,rows:(own.data?.payload??[]).map((v:Obj)=>({status:v.status,sku:v.SellerSKU,offers:v.Product?.Offers,errors:v.errors}))},offerStatus:{httpStatus:offers.httpStatus,status:offers.data?.payload?.status,summary:offers.data?.payload?.Summary,errors:offers.data?.errors},restrictions:{httpStatus:restrictions.httpStatus,rows:restrictions.data?.restrictions,errors:restrictions.data?.errors}};
 }
 async function offerPlan(asin:string,condition:string){
  const request=async(url:string)=>{
   const response=await amazonFetch(url,{headers:{'x-amz-access-token':token.access_token,'user-agent':'BussanDelivery/1.0'},timeoutMs:15000});
   const data=await response.json().catch(()=>null);if(!response.ok||!data)throw new SafeError(502,'Amazonの出品要件を取得できません（HTTP '+response.status+'）。');
   return data as Obj;
  };
  const eligibility=await request(endpoint+'/listings/2021-08-01/restrictions?'+new URLSearchParams({asin,sellerId:credentials.sellerId,marketplaceIds:marketplace,conditionType:conditionTypes[condition],reasonLocale:'ja_JP'}));
  const definition=await request(endpoint+'/definitions/2020-09-01/productTypes/PRODUCT?'+new URLSearchParams({marketplaceIds:marketplace,sellerId:credentials.sellerId,requirements:'LISTING_OFFER_ONLY',requirementsEnforced:'ENFORCED',locale:'ja_JP'}));
  const u=new URL(definition.schema?.link?.resource??'');if(u.protocol!=='https:'||!/(^|\.)amazonaws\.com$/.test(u.hostname))throw new SafeError(502,'Amazonの出品要件の保存先を確認できません。');
  const response=await amazonFetch(u,{redirect:'error',timeoutMs:15000}),schema=await response.json().catch(()=>null);
  if(!response.ok||!schema)throw new SafeError(502,'Amazonの出品要件を読み取れません。');
  return{restrictions:eligibility.restrictions,productType:definition.productType,requirements:definition.requirements,rootRequired:schema.required,rootProperties:Object.keys(schema.properties??{}),batteryDefinitions:catalogBatteryFacts({attributes:schema.properties}),attributeRequired:schema.properties?.attributes?.required,attributeProperties:Object.keys(schema.properties?.attributes?.properties??{})};
 }
 async function call(sku:string,method:'GET'|'PUT'|'PATCH',body?:Obj,preview=false){
  const params=new URLSearchParams({marketplaceIds:marketplace,issueLocale:'ja_JP',includedData:method==='GET'?'summaries,attributes,issues,offers,fulfillmentAvailability':'issues'});if(preview)params.set('mode','VALIDATION_PREVIEW');
  const response=await amazonFetch(endpoint+path+encodeURIComponent(sku)+'?'+params,{method,headers:{'x-amz-access-token':token.access_token,'x-amz-date':new Date().toISOString().replace(/[:-]|\.\d{3}/g,''),'Content-Type':'application/json','user-agent':'BussanDelivery/1.0 (Language=TypeScript; Platform=Supabase)'},body:body?JSON.stringify(body):undefined,timeoutMs:20000},method!=='GET'&&!preview);
  const data=await response.json().catch(()=>null);if(method==='GET'&&response.status===404)return null;
  if(response.status===429)throw new SafeError(429,'Amazonが混み合っているため、受け付けられませんでした（HTTP 429、'+(method==='GET'?'登録状況の確認':preview?'送信前の事前チェック':'送信')+'）。'+(method!=='GET'&&!preview?'Amazonには送信されていません。':'')+'1分ほど待ってから、もう一度押してください。');
  if(!response.ok)throw new SafeError(response.status>=500?502:response.status,'Amazon登録APIがエラーになりました（HTTP '+response.status+'、'+(method==='GET'?'登録状況の確認':preview?'送信前の事前チェック':'送信')+'）。'+([...issues(data),...apiErrors(data)].join(' ')||'アカウントの権限・状態を確認してください。'));
  if(!data||typeof data!=='object')throw new SafeError(502,'Amazonの登録結果を確認できません。');return data as Obj;
 }
 return{sellerId:credentials.sellerId,searchCatalog:async(keywords:string)=>{const r=await amazonFetch(endpoint+'/catalog/2022-04-01/items?'+new URLSearchParams({marketplaceIds:marketplace,includedData:'summaries',keywords,pageSize:'10'}),{headers:{'x-amz-access-token':token.access_token,'user-agent':'BussanDelivery/1.0'},timeoutMs:15000});if(!r.ok)throw new SafeError(502,'Amazonの商品を検索できません（HTTP '+r.status+'）。');return await r.json() as Obj;},offerPlan,diagnosePrice,inspectFba,submitPriceFeed,priceFeedStatus,catalog:async(asin:string)=>{const params=new URLSearchParams({marketplaceIds:marketplace,includedData:'attributes,productTypes'});const r=await amazonFetch(endpoint+'/catalog/2022-04-01/items/'+encodeURIComponent(asin)+'?'+params,{headers:{'x-amz-access-token':token.access_token,'user-agent':'BussanDelivery/1.0'},timeoutMs:15000});if(!r.ok)throw new SafeError(502,'Amazonの商品情報を取得できません（HTTP '+r.status+'）。');return await r.json() as Obj;},get:(sku:string)=>call(sku,'GET'),inspect:(sku:string)=>call(sku,'GET'),patchPrice:(sku:string,body:Obj,preview=false)=>call(sku,'PATCH',body,preview),put:(sku:string,body:Obj,preview=false)=>call(sku,'PUT',body,preview),patchImages:(sku:string,images:Obj,listing:Obj,preview=false)=>call(sku,'PATCH',{productType:photoProductType(listing),patches:imagePatches(images,listing)},preview)};
}
async function syncSelfListingStatus(db:any,body:Obj) {
 if((body.requestId!==undefined&&!uuid(body.requestId))||(body.after!==undefined&&!uuid(body.after)))
  throw new SafeError(400,'出品状態の照合対象を確認できません。');
 let query=db.from('amazon_listing_submissions')
  .select('request_id,item_id,sku,asin,account_id,seller_id,sales_channel,item_condition,items!inner(sku,status,sold_on)')
  .in('sales_channel',selfChannels).in('state',['accepted','uncertain','submitting','verified'])
  .eq('items.status','商品登録前').is('items.sold_on',null);
 if(body.requestId)query=query.eq('request_id',body.requestId);
 if(body.after)query=query.gt('request_id',body.after);
 const pageSize=5;
 const {data,error}=await query.order('request_id').limit(pageSize+1);
 if(error||!Array.isArray(data))throw new SafeError(503,'自己発送の出品受付履歴を確認できませんでした。');
 const accounts=new Map<AmazonAccountId,Promise<Awaited<ReturnType<typeof amazon>>>>();
 const results=await Promise.all(data.slice(0,pageSize).map(async (receipt:Obj)=>{
  const sku=String(receipt.items.sku);
  try {
   const accountId=accountFor(receipt.sales_channel);
   if(receipt.account_id!==accountId)throw new SafeError(409,'受付時のAmazonアカウントが一致しません。');
   if(!accounts.has(accountId))accounts.set(accountId,amazon(accountId));
   const api=await accounts.get(accountId)!;
   if(api.sellerId!==receipt.seller_id)throw new SafeError(409,'受付時のAmazon出品者が一致しません。');
   if(!observedSelfListing(await api.get(receipt.sku),receipt))return {sku,state:'waiting'};
   const {data:applied,error:applyError}=await db.rpc('apply_observed_amazon_self_listing',{
    p_request_id:receipt.request_id,p_expected_sku:sku,
   });
   if(applyError)throw new SafeError(503,'Amazonで購入可能ですが、在庫への反映に失敗しました。');
   return {sku,state:applied===true?'published':'changed'};
  }catch(error){return{sku,state:'error',error:error instanceof SafeError||error instanceof AmazonAccountError?error.message:'Amazonの照合に失敗しました。'};}
 }));
 return {results,nextAfter:data.length>pageSize?data[pageSize-1].request_id:undefined};
}
// Operator read-only inspection is bound to an existing, non-cancelled receipt.
// The private project dispatcher authenticates it; normal user routes retain Auth.getUser.
export async function inspectReceipt(svc:any,input:Obj,connect=amazon){
 if(input?.action!=='inspect-receipt'||!uuid(input.itemId)||!uuid(input.requestId))throw new SafeError(400,'対象の受付履歴を指定してください。');
 const {data:receipt,error}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',input.requestId).eq('item_id',input.itemId).maybeSingle();
 if(error||!receipt||!['accepted','uncertain','verified'].includes(receipt.state))throw new SafeError(404,'有効な受付履歴がありません。');
 const {data:current,error:itemError}=await svc.from('items').select(columns).eq('id',receipt.item_id).single();
 if(itemError||!current)throw new SafeError(404,'商品が見つかりません。');
 const api=await connect(accountFor(receipt.sales_channel));if(api.sellerId!==receipt.seller_id)throw new SafeError(409,'受付時の出品者が一致しません。');
 const summarize=(remote:Obj|null)=>remote?{sku:remote.sku,summaries:remote.summaries,offers:remote.offers,fulfillmentAvailability:remote.fulfillmentAvailability,attributes:Object.fromEntries(['merchant_suggested_asin','condition_type','purchasable_offer','fulfillment_availability','merchant_shipping_group'].filter(key=>remote.attributes?.[key]).map(key=>[key,remote.attributes[key]])),issues:(remote.issues??[]).map((issue:Obj)=>({code:issue.code,severity:issue.severity,message:typeof issue.message==='string'&&!/token|secret|authorization|password|Bearer/i.test(issue.message)?issue.message.slice(0,500):'',attributeNames:issue.attributeNames,enforcements:issue.enforcements})),imageAttributes:Object.keys(remote.attributes??{}).filter(key=>/image_locator/.test(key)),attributeNames:Object.keys(remote.attributes??{})}:null;
 const read=api.inspect??api.get;
 const original=await read(receipt.sku),currentListing=current.sku===receipt.sku?original:await read(current.sku);
 let catalogAccolade:Obj|undefined;
 if(input.inspectCatalogAccolade===true&&original&&catalogAccoladeIssue(original)){
  const catalog=await api.catalog(receipt.asin);
  if(catalog.asin!==receipt.asin)throw new SafeError(409,'商品カタログのASINが一致しません。');
  const attribute=catalog.attributes?.product_accolade;
  const attributeText=JSON.stringify(attribute??null);
  catalogAccolade={present:attribute!==undefined,containsMarkup:/<\/?[a-z][^>]*>|&lt;\/?[a-z]|javascript:/i.test(attributeText)};
 }
 let catalogIssues:Obj|undefined;
 if(input.inspectCatalogIssues===true){
  const catalog=await api.catalog(receipt.asin);
  if(catalog.asin!==receipt.asin)throw new SafeError(409,'商品カタログのASINが一致しません。');
  const fields=['model_name','model_number','variation_theme','parentage_level','child_parent_sku_relationship','color','size','style','item_name'];
  catalogIssues={productTypes:catalog.productTypes,catalogAttributes:Object.fromEntries(fields.filter(key=>catalog.attributes?.[key]).map(key=>[key,catalog.attributes[key]])),ownAttributes:Object.fromEntries(fields.filter(key=>original?.attributes?.[key]).map(key=>[key,original!.attributes[key]]))};
  const preview=await api.put(receipt.sku,listingBody({...current,sku:receipt.sku},catalog),true);
  catalogIssues.offerPreview={status:preview?.status,issues:preview?.issues};
 }
 const pricing=input.includePricing===true?await api.diagnosePrice(receipt.sku,receipt.asin,receipt.item_condition):undefined;
 const repair=typeof receipt.note==='string'&&receipt.note.startsWith('Amazon価格補正:')?JSON.parse(receipt.note.slice('Amazon価格補正:'.length)):null;
 const fba=input.includeFba===true&&/^FBA/.test(receipt.sales_channel)?await api.inspectFba(receipt.sku):undefined;
 const feed=input.includeFeed===true&&repair?.feed?.id?await api.priceFeedStatus(repair.feed.id):undefined;
 let history:Obj[]|undefined,photoEvidence:Obj|undefined,offerPlanEvidence:Obj|undefined;
 if(input.includeHistory===true){const {data:rows,error}=await svc.from('amazon_listing_submissions').select('request_id,sku,state').eq('item_id',receipt.item_id).order('created_at',{ascending:false}).limit(20);if(error)throw new SafeError(503,'過去の登録履歴を確認できません。');history=[];for(const row of rows??[]){if(row.sku===receipt.sku)continue;history.push({...row,remote:summarize(await read(row.sku))});}}
 if(input.includePhotos===true||input.includeOfferPlan===true){const {data:allPhotos,error}=await svc.from('item_photos').select('id,storage_path').eq('item_id',receipt.item_id).eq('photo_kind','product').order('sort_order').order('created_at');const photos=receipt.photo_ids?.length?receipt.photo_ids.map((id:string)=>allPhotos?.find((p:Obj)=>p.id===id)):allPhotos?.slice(0,6);if(photos?.some((p:Obj)=>!p))throw new SafeError(409,'受付時の商品写真が見つかりません。');if(error)throw new SafeError(503,'写真を確認できません。');if(photos?.length){const {data:signed,error}=await svc.storage.from('item-photos').createSignedUrls(photos.map((p:Obj)=>p.storage_path),600);if(error||signed?.some((p:Obj)=>!p.signedUrl))throw new SafeError(503,'写真の照合に失敗しました。');const images=offerImages(signed.map((p:Obj)=>p.signedUrl));if(input.includeOfferPlan===true){const payload=listingBody({...current,sku:receipt.sku});Object.assign(payload.attributes,images);const plan=await api.offerPlan(receipt.asin,receipt.item_condition),preview=await api.put(receipt.sku,payload,true);offerPlanEvidence={...plan,submittedAttributes:Object.keys(payload.attributes),photoCount:photos.length,preview};}photoEvidence={copiedImages:original?await verifyAmazonPhotoCopies(original,images,true):null,photoIds:photos.map((p:Obj)=>p.id),originalVerified:!!original&&verifiedImages(original,images),currentVerified:!!currentListing&&verifiedImages(currentListing,images),slots:Object.entries(original?.attributes??{}).filter(([key])=>/image_locator/.test(key)).map(([slot,values]:[string,any])=>({slot,entries:values.map((value:Obj)=>({keys:Object.keys(value),marketplace:value.marketplace_id,host:(()=>{try{return new URL(value.media_location).hostname}catch{return null}})(),matches:photos.filter((p:Obj)=>typeof value.media_location==='string'&&decodeURI(value.media_location).includes(p.storage_path)).map((p:Obj)=>p.id)}))}))};}}
 return{receipt:{requestId:receipt.request_id,sku:receipt.sku,asin:receipt.asin,price:receipt.price,condition:receipt.item_condition,channel:receipt.sales_channel,state:receipt.state},current:{id:current.id,sku:current.sku,asin:current.asin,price:current.planned_price,condition:current.condition,channel:current.sales_channel,status:current.status},original:summarize(original),currentListing:summarize(currentListing),pricing,feed,history,photoEvidence,offerPlanEvidence,fba,catalogAccolade,catalogIssues};
}
// Explicit operator repair of an existing receipt, never used by automatic resume.
// A durable compare-and-set reservation prevents retries from repeating a PATCH.
export async function repairReceiptPrice(svc:any,input:Obj,connect=amazon){
 if(!['repair-receipt-price','repair-receipt-price-feed'].includes(input?.action)||!uuid(input.itemId)||!uuid(input.requestId))throw new SafeError(400,'対象の受付履歴を指定してください。');
 const feedMode=input.action==='repair-receipt-price-feed';
 const {data:r,error}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',input.requestId).eq('item_id',input.itemId).maybeSingle();
 if(error||!r||!['accepted','uncertain','verified'].includes(r.state)||r.sku!==input.expectedSku||r.price!==input.expectedPrice||!Number.isSafeInteger(r.price)||r.price<1)throw new SafeError(409,'補正対象の受付履歴が一致しません。');
 const {data:current,error:itemError}=await svc.from('items').select(columns).eq('id',r.item_id).single();
 if(itemError||!current||current.sku!==input.expectedCurrentSku||current.asin!==r.asin||current.planned_price!==r.price||current.condition!==r.item_condition||current.sales_channel!==r.sales_channel)throw new SafeError(409,'現在の商品情報と補正価格が一致しません。');
 const api=await connect(accountFor(r.sales_channel));if(api.sellerId!==r.seller_id)throw new SafeError(409,'受付時の出品者が一致しません。');
 const remote=await api.get(r.sku),summary=remote?.summaries?.find((v:Obj)=>v.marketplaceId===marketplace);
 if(!remote||remote.sku!==r.sku||summary?.asin!==r.asin||summary?.conditionType!==conditionTypes[r.item_condition]||issues(remote).length)throw new SafeError(409,'既存のAmazon商品情報を照合できません。');
 const livePrice=effectivePrice(remote);
 if(livePrice===r.price)return{accepted:true,verified:true,sku:r.sku,price:livePrice,written:false};
 const previous=typeof r.note==='string'&&r.note.startsWith('Amazon価格補正:')?JSON.parse(r.note.slice('Amazon価格補正:'.length)):null;
 if(previous&&(!feedMode||previous.feed))return{accepted:true,verified:false,sku:r.sku,price:livePrice,written:false,note:'価格補正を送信済みです。再送せず反映を確認してください。'};
 if(feedMode&&(!previous||previous.state!=='accepted'||!Number.isFinite(Date.parse(previous.startedAt))||Date.now()-Date.parse(previous.startedAt)<600000))throw new SafeError(409,'既存の価格補正結果を先に確認してください。');
 const payload=receiptPricePatch(remote,r.price),preview=await api.patchPrice(r.sku,payload,true);
 if(!['VALID','ACCEPTED'].includes(preview?.status??'')||issues(preview).length)throw new SafeError(422,'Amazonが価格補正を受け付けませんでした。'+issues(preview).join(' '));
 const {data:latest,error:latestError}=await svc.from('items').select(columns).eq('id',current.id).single();
 if(latestError||!latest||!sameItem(current,latest))throw new SafeError(409,'補正の確認中に商品情報が変更されました。');
 const audit:Obj=feedMode?{...previous,feed:{startedAt:new Date().toISOString(),state:'sending'}}:{previousNote:r.note??null,startedAt:new Date().toISOString(),state:'sending',price:r.price,sku:r.sku,submissionId:null};
 const prefix='Amazon価格補正:',reservation=prefix+JSON.stringify(audit);
 let query=svc.from('amazon_listing_submissions').update({note:reservation}).eq('request_id',r.request_id).eq('state',r.state);
 query=r.note===null?query.is('note',null):query.eq('note',r.note);
 const {data:reserved,error:reserveError}=await query.select('request_id').maybeSingle();
 if(reserveError||!reserved)throw new SafeError(409,'価格補正の予約ができません。再送せず履歴を確認してください。');
 try{
  const result:Obj|null=feedMode?await api.submitPriceFeed(r.sku,payload):await api.patchPrice(r.sku,payload);
  if(result?.status!=='ACCEPTED'||issues(result).length)throw new SafeError(422,'Amazonが価格補正を受け付けませんでした。'+issues(result).join(' '));
  if(feedMode){audit.feed.state='accepted';audit.feed.id=result.feedId;}else{audit.state='accepted';audit.submissionId=typeof result.submissionId==='string'?result.submissionId:null;}
 }catch(e){
  // 429はAmazonが処理していない。拒否（rejected）として残すと二度と補正できなくなるので、予約を外して元に戻す。
  if(e instanceof SafeError&&e.status===429){await svc.from('amazon_listing_submissions').update({note:r.note??null}).eq('request_id',r.request_id).eq('note',reservation);throw e;}
  if(feedMode)audit.feed.state=e instanceof SafeError&&e.status<500?'rejected':'uncertain';else audit.state=e instanceof SafeError&&e.status<500?'rejected':'uncertain';await svc.from('amazon_listing_submissions').update({note:prefix+JSON.stringify(audit)}).eq('request_id',r.request_id).eq('note',reservation);throw e;}
 const {error:saveError}=await svc.from('amazon_listing_submissions').update({note:prefix+JSON.stringify(audit)}).eq('request_id',r.request_id).eq('note',reservation);
 if(saveError)throw new SafeError(503,'Amazon受付後の補正履歴を保存できません。再送せず結果を確認してください。');
 const result=await api.get(r.sku);
 return{accepted:true,verified:!!result&&effectivePrice(result)===r.price,sku:r.sku,price:result?effectivePrice(result):null,written:true,submissionId:audit.submissionId,feedId:audit.feed?.id};
}
// Explicit, one-shot operator verification requested by the owner. The same SKU
// is fully updated as an ASIN offer; product facts such as model_name are omitted.
// 出品前の確認（2026-12-02）：まだ出品していない商品を、Amazonの事前チェック（送信しない）だけにかけて、出品で止まる内容がないかを見る。DBもAmazonも書き換えない。
// 電池の項目の確認（2026-12-19）：Amazonのカタログの値と、項目の意味（1個分か合計かなど）を読むだけ。DBもAmazonも書き換えない。
export async function batteryFacts(input:Obj,connect=amazon){
 if(input?.action!=='battery-facts'||!Array.isArray(input.asins)||input.asins.length<1||input.asins.length>5||input.asins.some((v:unknown)=>typeof v!=='string'||!/^[0-9A-Z]{10}$/.test(v)))throw new SafeError(400,'ASINを1〜5件で指定してください。');
 const api=await connect('amazon-2'),items:Obj[]=[];
 for(const asin of input.asins){try{items.push({asin,battery:catalogBatteryFacts(await api.catalog(asin))});}catch(e){items.push({asin,error:e instanceof SafeError?e.message:'取得できません。'});}}
 return{items,definitions:input.includeDefinitions===true?(await api.offerPlan(input.asins[0],'非常に良い')).batteryDefinitions:undefined};
}
// Amazonから消えたASIN（404）の代わりを探す（2026-12-19。読むだけ。商品リストは変えない）。
export async function asinSearch(input:Obj,connect=amazon){
 const keywords=typeof input?.keywords==='string'?input.keywords.trim():'';
 if(input?.action!=='asin-search'||!keywords||keywords.length>100)throw new SafeError(400,'検索する言葉を指定してください。');
 const found=await(await connect('amazon-2')).searchCatalog(keywords);
 return{items:(found.items??[]).map((v:Obj)=>{const s=(v.summaries??[]).find((x:Obj)=>x.marketplaceId===marketplace);return{asin:v.asin,name:s?.itemName,model:s?.modelNumber,brand:s?.brand,color:s?.color};})};
}
export async function previewListing(svc:any,input:Obj,connect=amazon){
 if(input?.action!=='preview-listing'||!uuid(input.itemId))throw new SafeError(400,'対象商品を指定してください。');
 const {data:item,error}=await svc.from('items').select(columns).eq('id',input.itemId).single();
 if(error||!item)throw new SafeError(404,'商品が見つかりません。');
 const base={itemId:item.id,sku:item.sku};
 if(item.status!=='商品登録前')return{...base,result:'skip',note:'商品登録前ではありません。'};
 if(!item.asin)return{...base,result:'skip',note:'ASINがありません。'};
 const battery=batteryDeclaration(input.battery)??await savedBattery(svc,item.asin);
 // 本番の出品と同じく、写真の承認がなければ出品できない（Amazonのエラーではないので分けて返す）
 const {data:approved,error:approvalError}=await svc.rpc('listing_photos_approved',{p_item_id:item.id});
 // 2026-12-03 ユーザー指示「Amazon登録の直前まで確認」：写真が未承認でも、写真以外の出品内容はAmazonの事前チェックにかける。
 // 未承認の写真はAmazonに渡さない（事前チェックでも写真なし）。結果は photo-unapproved のまま、出品内容のチェック結果を添える。
 const photoPending=!!approvalError||approved!==true;
 let signed:Obj[]=[];
 if(!photoPending){
 // 写真はこの商品の商品写真（ドライブへ移していないもの）の先頭6枚で近似する。出品画面はログインした人の写真一覧から選ぶため完全には同じでない。
 // 写真そのもののずれは出品後の「写真の反映」確認で別に見る。この事前チェックはAmazonの項目エラーを見つけるためのもの。
  const {data:photos,error:photoError}=await svc.from('item_photos').select('id,storage_path').eq('item_id',item.id).eq('photo_kind','product').is('archived_at',null).order('sort_order').order('created_at');
  if(photoError||!photos?.length)return{...base,result:'error',note:'商品写真を確認できません。'};
  const {data:urls,error:signError}=await svc.storage.from('item-photos').createSignedUrls(photos.slice(0,6).map((p:Obj)=>p.storage_path),600);
  if(signError||!urls?.length||urls.some((p:Obj)=>!p.signedUrl))return{...base,result:'error',note:'Amazon用の商品写真を準備できません。'};
  signed=urls;
 }
 const api=await connect(accountFor(item.sales_channel));
 const remote=await api.get(item.sku);
 if(remote)return{...base,result:verifiedListing(remote,item)?'registered':'conflict',note:verifiedListing(remote,item)?'同じ内容でAmazonに登録済みです（出品で受付を作り、確認に進みます）。':'同じSKUがAmazonにありますが、ASIN・価格・コンディション・配送方式が一致しません。'};
 const catalog=await api.catalog(item.asin);
 if(catalog.asin!==item.asin)return{...base,result:'error',note:'Amazonの商品情報のASINが一致しません。'};
 const payload=listingBody(item);if(!photoPending)Object.assign(payload.attributes,offerImages(signed.map((p:Obj)=>p.signedUrl)));Object.assign(payload.attributes,listingBody(item,withBattery(catalog,battery)).attributes);
 const preview=await api.put(item.sku,payload,true);const errors=issues(preview);
 const valid=['VALID','ACCEPTED'].includes(preview?.status??'')&&!errors.length;
 if(photoPending)return{...base,result:valid?'photo-unapproved':'error',status:preview?.status??null,errors,...(valid?{}:{catalogBattery:catalogBatteryFacts(catalog)}),note:valid?'写真以外の出品内容はAmazonの事前チェックを通りました。管理アプリで商品写真の承認が必要です。':'管理アプリで商品写真の承認が必要です。写真以外の出品内容にもAmazonのエラーがあります。'};
 return{...base,result:valid?'ok':'error',status:preview?.status??null,errors,...(valid?{}:{catalogBattery:catalogBatteryFacts(catalog)})};
}
export async function revalidateAsinOffer(svc:any,input:Obj,connect=amazon){
 if(input.action!=='revalidate-asin-offer'||!uuid(input.itemId)||!uuid(input.requestId))throw new SafeError(400,'対象の受付を指定してください。');
 const {data:r,error}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',input.requestId).eq('item_id',input.itemId).maybeSingle();
 if(error||!r||r.state!=='accepted'||r.sku!==input.expectedSku||r.price!==input.expectedPrice)throw new SafeError(409,'再検証対象の受付が一致しません。');
 const {data:item,error:itemError}=await svc.from('items').select(columns).eq('id',r.item_id).single();
 if(itemError||!item||item.sku!==r.sku||item.status!=='商品登録前'||!/^FBA/.test(item.sales_channel??'')||!sameReceiptContent(item,r))throw new SafeError(409,'再検証前に商品が変更されています。');
 if(typeof r.note==='string'&&r.note.startsWith('AmazonASIN再検証:'))return{written:false,requestId:r.request_id,note:'同じSKUで送信済みです。再送せず結果を確認してください。'};
 const {data:approved,error:approvalError}=await svc.rpc('listing_photos_approved',{p_item_id:item.id});
 if(approvalError||approved!==true)throw new SafeError(409,'写真の承認が必要です。');
 const api=await connect(accountFor(r.sales_channel));if(api.sellerId!==r.seller_id)throw new SafeError(409,'出品者が一致しません。');
 const original=await api.get(r.sku),normalized=await validateRegisteredOffer(original,item,api,r);
 const summary=original?.summaries?.find((row:Obj)=>row.marketplaceId===marketplace);
 if(!normalized||!verifiedListing(normalized,item)||summary?.status?.includes('BUYABLE')||(original?.fulfillmentAvailability??[]).some((row:Obj)=>row.quantity))throw new SafeError(409,'既存のFBA出品を安全に照合できません。');
 const {data:photos,error:photoError}=await svc.from('item_photos').select('id,storage_path').eq('item_id',item.id).eq('photo_kind','product');
 const ids=r.photo_ids;
 if(photoError||!Array.isArray(ids)||!ids.length||ids.length>6||new Set(ids).size!==ids.length||ids.some(id=>!photos?.some((p:Obj)=>p.id===id)))throw new SafeError(409,'受付時の商品写真が一致しません。');
 const {data:signed,error:signError}=await svc.storage.from('item-photos').createSignedUrls(ids.map(id=>photos.find((p:Obj)=>p.id===id).storage_path),604800);
 if(signError||signed?.length!==ids.length||signed.some((p:Obj)=>!p.signedUrl))throw new SafeError(503,'出品写真を準備できません。');
 const payload=listingBody(item);Object.assign(payload.attributes,offerImages(signed.map((p:Obj)=>p.signedUrl)));
 const plan=await api.offerPlan(r.asin,r.item_condition);
 if(!Array.isArray(plan.restrictions)||plan.restrictions.length||plan.productType!=='PRODUCT'||plan.requirements!=='LISTING_OFFER_ONLY'||!Array.isArray(plan.rootProperties)||Object.keys(payload.attributes).some(key=>!plan.rootProperties.includes(key)))throw new SafeError(422,'ASIN出品の要件または制限を確認してください。');
 const preview=await api.put(r.sku,payload,true);
 if(!preview||!['VALID','ACCEPTED'].includes(preview.status)||issues(preview).length||preview.sku!==undefined&&preview.sku!==r.sku)throw new SafeError(422,'AmazonがASIN出品を受け付けませんでした。'+issues(preview).join(' '));
 const {data:latest,error:latestError}=await svc.from('items').select(columns).eq('id',item.id).single();
 if(latestError||!latest||!sameItem(item,latest))throw new SafeError(409,'送信直前に商品が変更されています。');
 const audit={previousNote:r.note??null,sku:r.sku,asin:r.asin,price:r.price,photoIds:ids,attributes:Object.keys(payload.attributes),fnSku:summary?.fnSku??null,at:new Date().toISOString()};
 const prefix='AmazonASIN再検証:',reservation=prefix+JSON.stringify({...audit,state:'sending'});
 let query=svc.from('amazon_listing_submissions').update({note:reservation}).eq('request_id',r.request_id).eq('state',r.state);
 query=r.note===null?query.is('note',null):query.eq('note',r.note);
 const {data:reserved,error:reserveError}=await query.select('request_id').maybeSingle();
 if(reserveError||!reserved)return{written:false,requestId:r.request_id,note:'別の処理が確認中です。再送しません。'};
 try{
  const result=await api.put(r.sku,payload,false);
  if(result?.status!=='ACCEPTED'||issues(result).length)throw new SafeError(422,'AmazonがASIN出品を受け付けませんでした。'+issues(result).join(' '));
  const {error:saveError}=await svc.from('amazon_listing_submissions').update({note:prefix+JSON.stringify({...audit,state:'accepted',submissionId:result.submissionId??null})}).eq('request_id',r.request_id).eq('note',reservation);
  if(saveError)throw new SafeError(503,'受付後の記録を保存できません。再送しないでください。');
  return{written:true,accepted:true,requestId:r.request_id,sku:r.sku,asin:r.asin,price:r.price,photoCount:ids.length,submissionId:result.submissionId??null};
 }catch(error){
  await svc.from('amazon_listing_submissions').update({note:prefix+JSON.stringify({...audit,state:'uncertain'})}).eq('request_id',r.request_id).eq('note',reservation);
  throw error;
 }
}
export async function handler(req:Request):Promise<Response>{
 const respond=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});if(req.method!=='POST')return respond(405,{error:'POSTのみ利用できます。'});
 try{
  const options={auth:{persistSession:false,autoRefreshToken:false},db:{schema:'app'}};
  if(req.headers.has('x-amazon-cron-token')){
   const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options);
   const {data,error}=await svc.rpc('verify_amazon_cron_token',{p_token:req.headers.get('x-amazon-cron-token')});
   if(error||data!==true)throw new SafeError(401,'定期処理の認証が必要です。');
   const body=await req.json().catch(()=>null);
   if(body?.action==='reconcile-pending'&&uuid(body.requestId))return respond(200,await reconcilePending(svc,body.requestId));
   if(body?.action!=='sync-status'||!uuid(body.requestId))throw new SafeError(400,'定期処理の照合対象を指定してください。');
   return respond(200,await syncSelfListingStatus(svc,body));
  }
  if(req.headers.has('x-delivery-dispatch')){
   const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false},db:{schema:'app'}});
   const {data:config,error}=await svc.rpc('delivery_push_config');
   if(error||!req.headers.get('x-delivery-dispatch')||req.headers.get('x-delivery-dispatch')!==config?.delivery_push_dispatch_token)throw new SafeError(401,'内部認証が必要です。');
   const input=await req.json().catch(()=>null);
   return respond(200,await(input?.action==='reconcile-receipt'?reconcileReceipt(svc,input):input?.action==='revalidate-asin-offer'?revalidateAsinOffer(svc,input):input?.action==='preview-listing'?previewListing(svc,input):input?.action==='battery-facts'?batteryFacts(input):input?.action==='asin-search'?asinSearch(input):['repair-receipt-price','repair-receipt-price-feed'].includes(input?.action)?repairReceiptPrice(svc,input):inspectReceipt(svc,input)));
  }
  const authorization=req.headers.get('authorization')??'';if(!/^Bearer\s+\S+$/i.test(authorization))throw new SafeError(401,'ログインが必要です。');
  const sb=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_ANON_KEY')!,{...options,global:{headers:{Authorization:authorization}}});
  const {data:user,error:authError}=await sb.auth.getUser(authorization.replace(/^Bearer\s+/i,''));if(authError||!user.user)throw new SafeError(401,'ログインが無効です。');
  const body=await req.json().catch(()=>null);
  if(body?.action==='sync-status'){
   const {data:admin,error}=await sb.rpc('is_admin');
   if(error||admin!==true)throw new SafeError(403,'出品状態の一括更新は管理者のみ利用できます。');
   const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options);
   return respond(200,await syncSelfListingStatus(svc,body));
  }
  if(!body||!['submit','resume','check','battery-suggest'].includes(body.action)||!uuid(body.itemId))throw new SafeError(400,'対象商品の指定が不正です。');
  const {data:item,error:itemError}=await sb.from('items').select(columns).eq('id',body.itemId).single();if(itemError||!item)throw new SafeError(404,'商品が見つかりません。');
  const [{data:staffId,error:staffError},{data:admin}]=await Promise.all([sb.rpc('current_staff_id'),sb.rpc('is_admin')]);
  const {data:staff,error:activeError}=await sb.from('staff').select('is_active').eq('id',staffId).single();
  if(staffError||activeError||!staff?.is_active||(!admin&&item.deliverer_id!==staffId))throw new SafeError(403,'この商品の出品権限がありません。');
  if(body.expectedSku!==undefined&&body.expectedSku!==item.sku||body.expectedPrice!==undefined&&body.expectedPrice!==item.planned_price)throw new SafeError(409,'確認後にSKUまたは予定販売価格が変更されています。出品画面を開き直してください。');
  if(!['商品登録前','出品中'].includes(item.status)||item.is_accessory&&!/^\d+c+[-_]/i.test(item.sku))throw new SafeError(409,'現在この商品を出品できません。');
  const accountId=accountFor(item.sales_channel),payload=listingBody(item);
  const svc=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,options);
  if(body.action==='battery-suggest')return respond(200,{battery:await suggestBattery(svc,item.asin!,async()=>(await amazon(accountId)).catalog(item.asin!))});
  const {data:pending,error:pendingError}=await svc.from('amazon_listing_submissions').select('*').eq('item_id',item.id).in('state',['submitting','accepted','uncertain','verified']).order('created_at',{ascending:false}).limit(1).maybeSingle();if(pendingError)throw new SafeError(503,'出品処理の履歴を確認できません。');
  let operation=pending as Obj|null;
  // Reconcile the original submission against its saved values before using current edits.
  const changedSubmission=()=>!!operation&&(operation.sku!==item.sku||operation.sales_channel!==item.sales_channel||operation.asin!==item.asin||(operation.followed_price??operation.price)!==item.planned_price||operation.item_condition!==item.condition||operation.description!==(item.description??''));
  const resuming=body.action==='resume';
  if(resuming&&!operation&&uuid(body.requestId)){const {data:prior,error}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',body.requestId).maybeSingle();if(error)throw new SafeError(503,'出品処理の履歴を確認できません。');operation=prior;}
  if(resuming&&(!operation||operation.item_id!==item.id||operation.request_id!==body.requestId))throw new SafeError(409,'確認対象の受付履歴が一致しません。');
  const waiting=(state:string,note:string)=>respond(200,{verified:false,state,note,requestId:operation!.request_id,workCompletedOn:operation!.work_completed_on});
  if(operation&&body.action!=='check')return respond(200,await reconcileReceipt(svc,{itemId:item.id,requestId:operation.request_id,expectedSku:item.sku,expectedPrice:item.planned_price,photoIds:body.photoIds,recoverMissing:body.action==='submit'}));
  const api=await amazon(accountId);
  if(body.action==='check'){
   let target=item;
   if(operation&&sameReceiptContent(item,operation)&&operation.seller_id===api.sellerId&&operation.sku!==item.sku){const {data:alias,error}=await svc.from('item_sku_aliases').select('item_id').eq('sku',operation.sku).maybeSingle();if(error||alias?.item_id!==item.id)throw new SafeError(409,'Amazon登録SKUと在庫の対応を確認できません。');target={...item,sku:operation.sku};}
   const remote=await validateRegisteredOffer(await api.get(target.sku),target,api,operation);return respond(200,{accountId,exists:!!remote,verified:!!remote&&verifiedListing(remote,target),state:operation?.state??null,note:remote?listingIssueMessage(remote,target.asin??'')||'AmazonにSKUの登録があります。':'AmazonにこのSKUはまだ登録されていません。'});
  }
  const remote=await api.get(item.sku);
  if(item.status!=='商品登録前')throw new SafeError(409,'Amazonに登録がない場合は、出品完了を取り消してから出品してください。');
  if(!uuid(body.requestId)||typeof body.workCompletedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(body.workCompletedOn)||Number.isNaN(Date.parse(body.workCompletedOn))||new Date(body.workCompletedOn+'T00:00:00Z').toISOString().slice(0,10)!==body.workCompletedOn||body.workCompletedOn>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date())||(item.purchased_at&&body.workCompletedOn<item.purchased_at))throw new SafeError(400,'作業完了日を確認してください。');
  const {data:approved,error:photoError}=await sb.rpc('listing_photos_approved',{p_item_id:item.id});if(photoError||approved!==true)throw new SafeError(409,'管理アプリで商品写真の承認が必要です。');
  const {images,photoIds}=await approvedImages(sb,svc,item.id,body.photoIds);Object.assign(payload.attributes,images);
  if(!operation){
   const {data:prior,error:priorError}=await svc.from('amazon_listing_submissions').select('*').eq('request_id',body.requestId).maybeSingle();if(priorError)throw new SafeError(503,'操作IDを確認できません。');
   if(prior){if(prior.item_id!==item.id)throw new SafeError(409,'操作IDが重複しています。');operation=prior;}
  }
  if(changedSubmission())throw new SafeError(409,'変更前の出品操作を確認済みです。画面を開き直して現在の内容で操作してください。');
  let owned=false;
  if(!operation){
   if(remote&&!verifiedListing(remote,item))throw new SafeError(409,'同じSKUがAmazonにありますが、ASIN・価格・コンディション・配送方式が一致しません。既存の出品は上書きしません。');
   if(!remote){const catalog=await api.catalog(item.asin!);if(catalog.asin!==item.asin)throw new SafeError(409,'Amazonの商品情報のASINが一致しません。');const entered=batteryDeclaration(body.battery);Object.assign(payload.attributes,listingBody(item,withBattery(catalog,entered??await savedBattery(svc,item.asin!))).attributes);const preview=await api.put(item.sku,payload,true);const errors=issues(preview);if(!['VALID','ACCEPTED'].includes(preview?.status??'')||errors.length)throw new SafeError(422,'Amazonが出品内容を受け付けませんでした。'+errors.join(' '),batteryMissing(preview)?{batteryNeeded:true}:{});
    // Amazonの事前チェックを通った値だけを、商品（ASIN）ごとに覚える
    if(entered){const {error}=await svc.from('amazon_battery_declarations').upsert({asin:item.asin,battery_count:entered.count,battery_weight_g:entered.weightGrams,declared_by:user.user.id,updated_at:new Date().toISOString()});if(error)throw new SafeError(503,'電池の情報を保存できません。Amazonへの送信は行っていません。');}}
   const {data:latest,error:latestError}=await sb.from('items').select(columns).eq('id',item.id).single();if(latestError||!latest||!sameItem(item,latest))throw new SafeError(409,'商品情報が変更されています。再読み込みしてください。');
   const record={request_id:body.requestId,item_id:item.id,requested_by:user.user.id,sku:item.sku,asin:item.asin,sales_channel:item.sales_channel,account_id:accountId,seller_id:api.sellerId,price:item.planned_price,item_condition:item.condition,description:item.description??'',work_completed_on:body.workCompletedOn,photo_ids:photoIds,photo_submitted_at:remote?null:new Date().toISOString(),photo_submitted_fingerprint:remote?null:await photoFingerprint(images),state:remote?'accepted':'submitting'};
   const {data:inserted,error:insertError}=await svc.from('amazon_listing_submissions').insert(record).select().single();
   if(insertError){if(insertError.code!=='23505')throw new SafeError(503,'出品処理を記録できません。Amazonへの送信は行っていません。');const {data:concurrent,error}=await svc.from('amazon_listing_submissions').select('*').eq('item_id',item.id).in('state',['submitting','accepted','uncertain']).limit(1).maybeSingle();operation=concurrent;if(error||!operation||changedSubmission())throw new SafeError(409,'別の出品処理を確認中です。出品画面を開き直してください。');return waiting('submitting','同じ商品の登録処理を確認中です。');}
   operation=inserted;owned=true;
  }
  if(operation!.state==='failed')return waiting('failed',operation!.note||'前回の出品は失敗しました。内容を確認して再度お試しください。');
  if(owned&&!remote){
   try{
    const result=await api.put(item.sku,payload);const errors=issues(result);if(result?.status!=='ACCEPTED'||errors.length)throw new SafeError(422,'Amazonが出品を受け付けませんでした。'+errors.join(' '));
    const {error:saveError}=await svc.from('amazon_listing_submissions').update({state:'accepted',submission_id:typeof result.submissionId==='string'?result.submissionId:null,note:'Amazon受付済み・登録結果を確認中'}).eq('request_id',operation!.request_id);if(saveError)throw new SafeError(502,'Amazonは受け付けましたが履歴の更新に失敗しました。再送せず結果を確認してください。');
   }catch(e){const failed=e instanceof SafeError&&e.status>=400&&e.status<500;await svc.from('amazon_listing_submissions').update({state:failed?'failed':'uncertain',note:e instanceof SafeError?e.message:'Amazonへの送信結果が不明です。再送せず登録結果を確認します。'}).eq('request_id',operation!.request_id);throw e;}
  }
  return respond(200,await reconcileReceipt(svc,{itemId:item.id,requestId:operation!.request_id,expectedSku:item.sku,expectedPrice:item.planned_price,photoIds,recoverMissing:owned&&!!remote},async()=>api));
 }catch(e){return respond(e instanceof SafeError||e instanceof AmazonAccountError?e.status:502,{...(e instanceof SafeError?e.extra:{}),error:e instanceof SafeError||e instanceof AmazonAccountError?e.message:'Amazonとの通信結果を確認できません。再送せず登録結果を確認してください。'});}
}
if(import.meta.main)Deno.serve(handler);
