import type {DeliveryTask} from './types';
import {catalogProductCategory} from './productCategory';
export interface SellerDraft {
 title:string;description:string;price:number;condition:string;shippingMethod:string;shippingPayer:string;dispatchDays:string;origin:string;
 category:'ブルーレイレコーダー'|'テレビ'|'モニター'|'小物';listingCategory?:string;
 /** メルカリの出品カテゴリを自動で決めたときの番号と道筋（上の段から）。手で書き換えたら消す（2026-12-11）。 */
 mercariCategoryId?:number;mercariCategoryTrail?:{id:number;name:string}[];yahooCategoryId?:number;yahooCategoryTrail?:{id:number;name:string}[];
size:string;weightKg?:string;dropoff:string;auctionDays:number;closingHour:number;autoExtend:boolean;autoRelist:boolean;
}
export interface YahooListingShipping {
 category:SellerDraft['category']|null;
 shippingMethod:string;
 origin:string;
 dropoff:string;
 size?:string;
 weightKg?:string;
 source:'fixed'|'sale'|'review';
}

/** Amazonのカタログにある箱の大きさ（商品リスト）。小型・標準・大型・特大型の商品だけ。 */
export interface PackageSize {tier:string;sidesMm:number[];weightG:number}
const PARCELS:[size:number,kg:number][]=[[60,2],[80,5],[100,10],[120,15],[140,20],[160,25],[180,30],[200,30]];
/** 箱の3辺の合計と重さから、宅急便・ゆうパックのサイズ（例 '80'）。入らなければ空。 */
export function packageParcelSize(pkg:PackageSize):string {
 const total=pkg.sidesMm.reduce((sum,side)=>sum+side,0);
 return String(PARCELS.find(([cm,kg])=>total<=cm*10&&pkg.weightG<=kg*1000)?.[0]??'');
}
/** 2026-12-19 ユーザー指示：配送方法・サイズを大きさごとに変える。箱がそのまま入る一番小さいものを初期値にする。 */
export function packageShippingSize(method:string,pkg?:PackageSize|null):string {
 if(!pkg||pkg.sidesMm.length!==3||![...pkg.sidesMm,pkg.weightG].every(value=>value>0))return '';
 const [long=0,middle=0,short=0]=[...pkg.sidesMm].sort((a,b)=>b-a),total=long+middle+short;
 const inside=(a:number,b:number,c:number)=>long<=a&&middle<=b&&short<=c;
 const flat=total<=600&&long<=340&&short<=30&&pkg.weightG<=1000;
 const parcel=packageParcelSize(pkg),cm=Number(parcel);
 if(/日本郵便|ゆうゆう/.test(method)){
  if(flat)return 'ゆうパケット';
  if(inside(240,170,70)&&pkg.weightG<=2000)return 'ゆうパケットプラス';
  if(method!=='ゆうゆうメルカリ便')return cm>160?total<=1700&&pkg.weightG<=25000?'170':'':parcel;
  return !cm||total>1700||pkg.weightG>25000?'':cm<=100?'ゆうパック60〜100':'ゆうパック120〜170';
 }
 if(flat)return 'ネコポス';
 if(inside(250,200,50))return '宅急便コンパクト';
 if(method!=='らくらくメルカリ便')return parcel;
 return !cm?'':cm<=160?'宅急便60〜160':'宅急便180〜200';
}
/** 区分ごとに、使わない配送サイズを選択肢から外す（今選んでいるサイズは必ず残す）。区分が分からなければ全部出す。 */
export function packageShippingChoices(sizes:string[],pkg?:PackageSize|null,current=''):string[] {
 const [min,max]=pkg?.tier==='小型'?[0,100]:pkg?.tier==='標準'?[0,120]:pkg?.tier==='大型'?[60,200]:pkg?.tier==='特大型'?[160,200]:[0,999];
 return sizes.filter(size=>{
  if(size===current)return true;
  const range=size.match(/(\d+)(?:〜(\d+))?$/);
  if(!range)return min===0;
  return Number(range[2]??range[1])>=min&&Number(range[1])<=max;
 });
}

export function applyYahooListingShipping(draft:SellerDraft,rule:YahooListingShipping,pkg?:PackageSize|null):SellerDraft {
 const category=rule.category??draft.category;
 const size=rule.size??(category==='ブルーレイレコーダー'?'120':category==='モニター'||category==='テレビ'?'140':packageShippingSize(rule.shippingMethod,pkg));
 const boxKg=!rule.size&&category==='小物'&&pkg&&/^\d+$/.test(size)?[2,5,10,15,20,25,...(Number(size)>=180?[30]:[])].find(kg=>pkg.weightG<=kg*1000):undefined;
 return {...draft,category,shippingMethod:rule.shippingMethod,origin:rule.origin,dropoff:rule.dropoff,size,
  weightKg:rule.weightKg??(['ブルーレイレコーダー','モニター','テレビ'].includes(category)?'5':boxKg?String(boxKg):undefined)};
}

export function yahooListingSizes(method:string):string[] {
 if(method==='おてがる配送（日本郵便）')return ['60','80','100','120','140','160','170','ゆうパケットプラス','ゆうパケットポストmini','ゆうパケット'];
 if(method==='おてがる配送（ヤマト運輸）')return ['60','80','100','120','140','160','180','200','ネコポス','宅急便コンパクト'];
 return [];
}
export const SMALL_PACKAGES=[
 {name:'ネコポス',dimensions:'3辺合計60cm以内・長辺34cm以内・厚さ3cm以内・1kg以内（最小23×11.5cm）'},
 {name:'宅急便コンパクト',dimensions:'専用BOX：25×20×5cm'},
 {name:'ゆうパケットプラス',dimensions:'専用箱：24×17×7cm・2kg以内'},
 {name:'ゆうパケットポストmini',dimensions:'専用封筒内寸：21.1×16.8cm・2kg以内・郵便ポストに入る厚さ'},
 {name:'ゆうパケットポスト',dimensions:'専用箱または発送用シール・2kg以内・郵便ポストに入る厚さ'},
 {name:'ゆうパケット',dimensions:'3辺合計60cm以内・長辺34cm以内・厚さ3cm以内・1kg以内'},
] as const;
export function sellerDefaults(task:DeliveryTask,manufacturer=''):SellerDraft{
 const name=task.deliverer_name||'',yahoo=task.sales_channel==='ヤフオク';
 const postal=/吉光|コエル/.test(name),ishikawa=/石川/.test(name),kubota=/久保田/.test(name),doi=/土井/.test(name),shinkawa=/新川/.test(name);
 const origin=ishikawa?'山梨県':kubota?'愛媛県':doi?'新潟県':/コエル/.test(name)?'埼玉県':shinkawa||/吉光/.test(name)?'千葉県':'';
 const dropoff=postal?'ローソン':ishikawa?'ヤマト営業所':kubota||doi||shinkawa?'セブンイレブン':'';
 const listing=task.description?.match(/^商品名（(?:メルカリ|ヤフオク)）\r?\n([\s\S]*?)\r?\n\r?\n説明文\r?\n([\s\S]*)$/);
 const title=[task.title,task.model_no].filter(Boolean).join(' ');
 const category=catalogProductCategory(task)??(/ブルーレイ|blu.?ray|UBP-|BDP-|BDZ-|DMR-|DBR-|BD-|2B-|4B-/i.test(title)?'ブルーレイレコーダー':/テレビ|TV|液晶テレビ/i.test(title)?'テレビ':/モニター|モニタ|ディスプレイ/i.test(title)?'モニター':'小物');
 const makerText=[manufacturer,title].join(' ').normalize('NFKC');
 const maker=/SONY|ソニー|BDZ-|BDP-S|UBP-X/i.test(makerText)?'ソニー':/Panasonic|パナソニック|DMR-/i.test(makerText)?'パナソニック':/SHARP|シャープ|(?:2B|4B|BD)-/i.test(makerText)?'シャープ':/TOSHIBA|東芝|DBR-/i.test(makerText)?'東芝':/三菱|MITSUBISHI/i.test(makerText)?'三菱電機':'';
 const handheldGps=task.sales_channel==='メルカリ'&&!task.is_accessory&&[task.model_no,task.title].some(value=>
  /^(?:garmin\s+)?inreach[\s-]*mini(?:\s*2)?$/i.test(value?.normalize('NFKC').trim()??''));
 const listingCategory=handheldGps?'ハンディGPS':yahoo&&category==='ブルーレイレコーダー'&&maker?`${category} > ${maker}`:category==='小物'?(!yahoo&&/\bVideoMic(?:ro)?\b/i.test(title.normalize('NFKC'))?'コンデンサーマイク':/ヘッドホン|ヘッドフォン|headphone/i.test(title)?'ヘッドホン':/イヤホン|earphone/i.test(title)?'イヤホン':/リモコン/.test(title)?'リモコン':/スピーカー/.test(title)?'スピーカー':/アンプ/.test(title)?'アンプ':''):category==='モニター'?'ディスプレイ・モニター':category;
 return {title:listing?.[1]||task.title,description:listing?.[2]||task.description||'',price:Math.ceil((task.planned_price||0)*(yahoo?(task.condition==='可'?.2:.35):.8)),
 condition:!task.condition?'':yahoo?task.condition==='可'?'傷や汚れあり':'やや傷や汚れあり':task.condition==='可'?'全体的に状態が悪い':task.condition==='良い'?'やや傷や汚れあり':'目立った傷や汚れなし',
 shippingMethod:yahoo?(postal?'おてがる配送（日本郵便）':'おてがる配送（ヤマト運輸）'):postal?'ゆうゆうメルカリ便':'らくらくメルカリ便',shippingPayer:yahoo?'購入者負担':'出品者負担',dispatchDays:yahoo?'3〜7日':'4〜7日',origin,category,listingCategory,weightKg:yahoo&&category!=='小物'?'5':undefined,size:category==='ブルーレイレコーダー'?(yahoo?'120':'100'):category==='テレビ'||category==='モニター'?'140':'',dropoff,auctionDays:3,closingHour:23,autoExtend:true,autoRelist:false};
}

/** Manufacturer branches cannot be selected using only their parent category. */
export function sellerListingCategoryError(draft:Pick<SellerDraft,'category'|'listingCategory'>,salesChannel:string|null):string{
 if(!['メルカリ','ヤフオク'].includes(salesChannel??''))return '';
 if(!draft.listingCategory?.trim())return '出品カテゴリを入力してください（販売サイトのカテゴリ名）。';
 return salesChannel==='ヤフオク'&&draft.category==='ブルーレイレコーダー'&&(!draft.listingCategory?.trim()||draft.listingCategory.normalize('NFKC').replace(/\s/g,'')==='ブルーレイレコーダー')
  ?'出品カテゴリはメーカーまで指定してください（例：ブルーレイレコーダー > ソニー）。':'';
}

/** A saved shipping method must never inherit a drop-off from another carrier. */
export function sellerShippingPlaces(method:string):string[]{
 return /日本郵便|ゆうゆう/.test(method)?['ローソン','郵便局']:['ヤマト営業所','セブンイレブン'];
}
export function sellerShippingSizes(method:string):string[]{
 if(method==='ゆうゆうメルカリ便')return ['ゆうパケット','ゆうパケットポストmini','ゆうパケットポスト','ゆうパケットプラス','ゆうパック60〜100','ゆうパック120〜170'];
 if(method==='らくらくメルカリ便')return ['ネコポス','宅急便コンパクト','宅急便60〜160','宅急便180〜200'];
 const postal=/日本郵便|ゆうゆう/.test(method);
 return ['100','120','140',...SMALL_PACKAGES.filter(value=>postal?value.name.startsWith('ゆう')&&value.name!=='ゆうパケットポスト':value.name==='宅急便コンパクト').map(value=>value.name)];
}
export function mercariShippingSize(method:string,size:string):string{
 if(method==='ゆうゆうメルカリ便'){
  if(['60','80','100'].includes(size))return 'ゆうパック60〜100';
  if(['120','140','160','170'].includes(size))return 'ゆうパック120〜170';
 }
 if(method==='らくらくメルカリ便'){
  if(['60','80','100','120','160'].includes(size))return '宅急便60〜160';
  if(['140','180','200'].includes(size))return '宅急便180〜200';
 }
 return size;
}
export function sellerShippingCodeError(draft:Pick<SellerDraft,'shippingMethod'|'size'|'dropoff'>):string{
 if(draft.shippingMethod==='らくらくメルカリ便'&&draft.size==='宅急便180〜200'&&draft.dropoff==='セブンイレブン')
  return '宅急便180〜200はセブンイレブンで発送できません。発送場所を確認してください。';
 return sellerShippingError(draft);
}
export function sellerShippingError(draft:{shippingMethod?:unknown;size?:unknown;dropoff?:unknown}):string{
 if(typeof draft.shippingMethod!=='string'||!draft.shippingMethod)return '配送方法を確認してください';
 if(typeof draft.size!=='string'||!sellerShippingSizes(draft.shippingMethod).includes(draft.size))return '配送方法に対応する配送サイズを選択してください';
 if(typeof draft.dropoff!=='string'||!sellerShippingPlaces(draft.shippingMethod).includes(draft.dropoff))return '配送方法に対応する発送場所を選択してください';
 return '';
}
export function sellerShippingDraft(defaults:SellerDraft,saved:Partial<SellerDraft>|null={}):SellerDraft{
 const draft={...defaults,...(saved??{})},places=sellerShippingPlaces(draft.shippingMethod);
 const size=mercariShippingSize(draft.shippingMethod,draft.size);
 return {...draft,size:sellerShippingSizes(draft.shippingMethod).includes(size)?size:'',
  dropoff:draft.dropoff&&saved?.dropoff===draft.dropoff&&draft.shippingMethod.endsWith('メルカリ便')
   ?draft.dropoff:places.includes(draft.dropoff)?draft.dropoff:places.includes(defaults.dropoff)?defaults.dropoff:places[0]!};
}
