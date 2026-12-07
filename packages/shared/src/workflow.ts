import type {DeliveryTask} from './types';
export type InventoryAction='receive'|'work_complete'|'return_request_complete'|'return_request_cancel'|'inspection_complete'|'inspection_cancel'|'report'|'report_cancel'|'send_back'|'supplier_check'|'supplier_return_complete'|'supplier_return_cancel'|'return_impossible'|'yahoo_instruction'|'yahoo_instruction_cancel'|'compensation_complete'|'compensation_denied'|'listing_complete'|'listing_cancel'|'trade_cancel'|'resell';
export type ProductPanel='photos'|'packingPhotos'|'description'|'messages'|'comments'|'listing'|'shipping'|'selfShipping';
export interface WorkflowButton {key:InventoryAction|ProductPanel;label:string;note?:boolean;confirmation?:string;disabled?:boolean}
const forwardActions=new Set<WorkflowButton['key']>(['receive','work_complete','return_request_complete','inspection_complete','report','supplier_return_complete','return_impossible','listing','listing_complete','shipping','selfShipping','supplier_check','yahoo_instruction','compensation_complete','compensation_denied']);
export function workflowButtonDirection(key:WorkflowButton['key']):'forward'|'back'|undefined {
 return key.endsWith('_cancel')||key==='resell'||key==='send_back'?'back':forwardActions.has(key)?'forward':undefined;
}
export const RECEIVE_CONFIRMATION='商品を受け取りましたか？ 検品中に進み、仕入れ先へ取引メッセージ（受取評価が少し遅れる旨のお詫び）を自動で送ります。メルカリの取引は、その夜の巡回で受取評価も行います。';
export const isAmazonReturn=(task:Pick<DeliveryTask,'marketplace'>)=>task.marketplace==='Amazon返品'||task.marketplace==='動作品Amazon返品';
export const sendsSupplierReturnMessage=(marketplace:DeliveryTask['marketplace'])=>marketplace==='ヤフオク'||marketplace==='メルカリ';
const selfShippingChannel=/^自己発送(?:[12１２])?$/;
export const canAddPackingPhotos=(task:Pick<DeliveryTask,'status'|'sales_channel'>)=>/^FBA(?:[12１２])?$/.test(task.sales_channel??'') ? task.status==='商品登録前' : (selfShippingChannel.test(task.sales_channel??'')||['ヤフオク','メルカリ'].includes(task.sales_channel??''))&&task.status==='出品中';
/** The selected inventory tab never controls an individual product's commands. */
export function deliveryWorkflowButtons(task:DeliveryTask):WorkflowButton[]{
 if(task.is_accessory&&!/^\d+[a-z]*c-/i.test(task.sku))return [];
 const amazon=isAmazonReturn(task);
 switch(task.status){
 // 2026-12-07 ユーザー指示：受取前→検品中は追跡番号ではなく「受取」ボタン。押すと仕入れ先へ取引メッセージ（受取評価が少し遅れる旨）を送る
 case '受取前':return amazon?[]:[{key:'receive',label:'受取',confirmation:RECEIVE_CONFIRMATION}];
 case 'Amazon返送依頼':return [{key:'return_request_complete',label:'発送依頼済'}];
 case '検品中':return [{key:'inspection_complete',label:'検品完了'},{key:'report',label:amazon?'破損報告':'動作不良',note:true},...(amazon?[{key:'return_request_cancel' as const,label:'返送依頼取消'}]:[])];
 // 2026-12-03 ユーザー指示：FBA商品の出品ボタンは「商品登録」と表示する（自己発送は「出品」のまま）。
 case '商品登録前':return [
  {key:'photos',label:'商品写真'},
  ...(canAddPackingPhotos(task)?[{key:'packingPhotos' as const,label:'梱包写真'}]:[]),
  ...(task.sales_channel==='メルカリ'||task.sales_channel==='ヤフオク'?[{key:'listing' as const,label:'出品'}]:/^FBA(?:[12１２])?$/.test(task.sales_channel??'')||selfShippingChannel.test(task.sales_channel??'')?[{key:'listing_complete' as const,label:/^FBA(?:[12１２])?$/.test(task.sales_channel??'')?'商品登録':'出品'}]:[]),
  ...(task.workflow_decision==='yahoo'?[{key:'yahoo_instruction_cancel' as const,label:'販売不可取消'},...(task.has_malfunction_reply?[{key:'comments' as const,label:'仕入担当者へメッセージ'}]:[])]:!task.workflow_decision?[{key:'inspection_cancel' as const,label:'検品完了取消'}]:[])];
 case '出品中':return [...(canAddPackingPhotos(task)?[{key:'packingPhotos' as const,label:'梱包写真'}]:[]),...(task.seller_message_attention?[{key:'messages' as const,label:'取引メッセージを確認'}]:[]),{key:'listing_cancel',label:'出品中取消',note:true,confirmation:'実際に出品されていないことを確認しましたか？ サイトの出品は取り下げません。'}];
 case '取引中': {
  const marketplace=task.sales_channel==='メルカリ'||task.sales_channel==='ヤフオク';
  return [
   ...(selfShippingChannel.test(task.sales_channel??'')&&!task.shipped_on?[{key:'selfShipping' as const,label:'自己発送'}]:[]),
   ...(marketplace?[{key:'shipping' as const,label:'発送'},{key:'messages' as const,label:task.seller_message_attention?'取引メッセージを確認':'取引メッセージ'}]:[]),
   {key:'trade_cancel',label:'出品中へ',note:true,confirmation:'アプリ内だけを出品中へ戻します。サイトのキャンセル手続きは行いません。'},
   {key:'resell',label:'商品登録前へ',note:true,confirmation:marketplace
    ? '販売サイトで取引の中止と旧出品の終了を確認しましたか？ アプリに中止の履歴を残し、商品登録前へ戻します。'
    : '購入者からの返品を確認し、商品登録前へ戻します。'},
  ];
 }
 case '動作不良':return [{key:'comments',label:'仕入担当者へメッセージ'},{key:'messages',label:'取引メッセージ'},{key:'supplier_return_complete',label:'返品完了',disabled:!task.supplier_contact_requested_at},{key:'return_impossible',label:'返品不可',disabled:!task.supplier_contact_requested_at},{key:'report_cancel',label:'動作不良取消'}];
 case 'Amazon補填申請中':return [{key:'compensation_complete',label:'補填完了'},...(!task.packed_on?[{key:'work_complete' as const,label:'作業完了'}]:[])];
 case '返品処理':return amazon?[]:[
  ...(task.return_tracking_no&&sendsSupplierReturnMessage(task.marketplace)?[{key:'messages' as const,label:'取引メッセージ'}]:[]),
  {key:'supplier_return_cancel',label:'返品完了取消'},
 ];
 default:return [];
 }
}
export function managementWorkflowButtons(status:DeliveryTask['status']):WorkflowButton[]{
 return status==='Amazon補填申請中'?[{key:'send_back',label:'差し戻し'},{key:'compensation_complete',label:'補填完了'},{key:'compensation_denied',label:'補填却下'}]:status==='動作不良'?[{key:'send_back',label:'差し戻し'},{key:'supplier_check',label:'仕入先確認'},{key:'yahoo_instruction',label:'ヤフオク販売指示'}]:[];
}
