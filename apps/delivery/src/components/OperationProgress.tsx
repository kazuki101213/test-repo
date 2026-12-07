import type {SellerOperation,YahooShippingWait} from '../api';
export type OperationPhase='checking'|'confirmation'|'submitting'|'waiting'|'complete'|'failed';
export type PendingSellerOperation={kind:string;state:'sending'|'uncertain'};
const timeFormatter=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export function formatOperationTime(value:string){return Number.isNaN(Date.parse(value))?'':timeFormatter.format(new Date(value));}
export function operationLabel(kind:string){return ({listing:'出品',shipping_code:'発送コード取得',register_package:'専用資材登録・コード取得',ship_notice:'発送通知',message_sync:'メッセージ取得',message_send:'メッセージ送信'} as Record<string,string>)[kind]??'操作';}
/**
 * 2026-12-07 ユーザー指示：ヤフオクで落札者がまだ支払っていない（取引画面に配送コードの発行欄が無い）ときは、
 * 「停止」ではなく「支払い待ち」と分かるように出す。裏で自動でやり直している（DB の queue_packed_shipping_code、最初から7日間）。
 */
export const YAHOO_PAYMENT_WAIT_NOTE='ヤフオク取引画面に配送コードの発行欄がまだありません';
export function isYahooPaymentWait(op:Pick<SellerOperation,'kind'|'status'|'result'>){
 return op.kind==='shipping_code'&&op.status==='failed'&&typeof op.result.note==='string'&&op.result.note.startsWith(YAHOO_PAYMENT_WAIT_NOTE);
}
export const YAHOO_PAYMENT_WAIT_TITLE='発送コード：落札者の支払い待ち';
export const YAHOO_PAYMENT_WAIT_TEXT='落札者の支払い・配送方法の選択が済むと、自動で発送コードを取得します（最初の確認から7日間、自動で確認を続けます）。';
// 2026-12-07 ユーザー指示：7日たって自動の確認が止まった後も「自動で確認中」と出ていたので、止まったことが分かるように出す。
export const YAHOO_PAYMENT_STOPPED_TITLE='発送コード：落札者の支払いを7日間確認できませんでした';
export const YAHOO_PAYMENT_STOPPED_TEXT='自動の確認は終わりました。落札者の支払い・配送方法の選択が済んだら、「発送コード表示」を押してください。';
export const YAHOO_PAYMENT_UNPACKED_TEXT='落札者の支払い・配送方法の選択が済んだら、「発送コード表示」を押してください（梱包済みにすると、自動で確認します）。';
/** 支払い待ちの状態：'active'=自動で確認中、'stopped'=7日たって終了、'manual'=梱包前などで自動の確認なし。DBの状態が無いとき（古い応答）は 'active'。 */
export function yahooPaymentWaitState(wait?:YahooShippingWait|null):'active'|'stopped'|'manual'{
 if(!wait)return 'active';
 if(wait.active)return 'active';
 return wait.window_open?'manual':'stopped';
}

export default function OperationProgress({phase,note,verifiedAt,title}:{phase:OperationPhase|null;note:string;verifiedAt:string|null;title?:string}){
 if(!phase)return null;
 const heading=title??{checking:'出品内容を確認中',confirmation:'出品の確認待ち',submitting:'Amazonへ送信中',waiting:'Amazonの反映を確認中',complete:'Amazon登録完了',failed:'登録を完了できませんでした'}[phase];
 const formatted=verifiedAt?formatOperationTime(verifiedAt):'';
 return <div className="operation-progress" data-phase={phase} role="status" aria-live="polite" aria-atomic="true">
  <strong>{heading}</strong>
  {phase==='complete'&&formatted&&<div>完了日時：<time dateTime={verifiedAt!}>{formatted}</time></div>}
  {note&&<div>{note}</div>}
 </div>;
}
export function SellerOperationProgress({operation,pending,yahooWait}:{operation?:SellerOperation;pending:PendingSellerOperation|null;yahooWait?:YahooShippingWait|null}){
 if(!operation&&!pending)return null;
 if(!pending&&operation&&isYahooPaymentWait(operation)){
  const at=operation.finished_at?formatOperationTime(operation.finished_at):'';
  const state=yahooPaymentWaitState(yahooWait),until=yahooWait?.until?formatOperationTime(yahooWait.until):'';
  if(state==='stopped')return <OperationProgress phase="failed" title={YAHOO_PAYMENT_STOPPED_TITLE} note={YAHOO_PAYMENT_STOPPED_TEXT+(at?'最終確認：'+at:'')} verifiedAt={null}/>;
  if(state==='manual')return <OperationProgress phase="waiting" title={YAHOO_PAYMENT_WAIT_TITLE} note={YAHOO_PAYMENT_UNPACKED_TEXT+(at?'最終確認：'+at:'')} verifiedAt={null}/>;
  return <OperationProgress phase="waiting" title={YAHOO_PAYMENT_WAIT_TITLE} note={(until?'落札者の支払い・配送方法の選択が済むと、自動で発送コードを取得します（'+until+'まで自動で確認を続けます）。':YAHOO_PAYMENT_WAIT_TEXT)+(at?'最終確認：'+at:'')} verifiedAt={null}/>;
 }
 const label=operationLabel(pending?.kind??operation!.kind);
 const checking=operation?.status==='uncertain'&&['queued','running'].includes(String(operation.result.read_check_state));
 const phase:OperationPhase=pending?(pending.state==='sending'?'submitting':'waiting'):operation!.status==='succeeded'?'complete':operation!.status==='failed'?'failed':operation!.status==='running'?'submitting':'waiting';
 const state=pending?(pending.state==='sending'?'依頼を送信中':'結果の確認が必要'):checking?'出品済み商品を確認中':({queued:'実行待ち',running:'実行中',succeeded:'完了',failed:'停止',uncertain:'結果の確認が必要'} as const)[operation!.status];
 const note=pending?'':typeof operation?.result.last_check_note==='string'?operation.result.last_check_note:typeof operation?.result.note==='string'?operation.result.note:'';
 return <OperationProgress phase={phase} title={label+(phase==='complete'?'完了':'：'+state)} note={note} verifiedAt={pending?null:operation?.finished_at??null}/>;
}
