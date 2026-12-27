import { getSupabase } from '@bussan/shared';
export type PurchaseSyncProfile = { profileId: string; accounts: string[]; status: 'queued'|'running'|'completed'|'failed'|'expired'; result: { imported?: number; errors?: number; note?: string } };
export type PurchaseSyncStatus = { requestId: string|null; profiles: PurchaseSyncProfile[] };
export async function fetchPurchaseSync(): Promise<PurchaseSyncStatus> {
 const {data,error}=await getSupabase().rpc('purchase_sync',{p_action:'status'});if(error)throw error;return data as PurchaseSyncStatus;
}
export async function requestPurchaseSync(id: string): Promise<PurchaseSyncStatus> {
 const {data,error}=await getSupabase().rpc('purchase_sync',{p_action:'request',p_request_id:id});if(error)throw error;return data as PurchaseSyncStatus;
}
export function purchaseSyncSummary(status: PurchaseSyncStatus|null) {
 const profiles=status?.profiles||[],active=profiles.some(p=>p.status==='queued'||p.status==='running');
 const ended=(p:PurchaseSyncProfile)=>['completed','failed','expired'].includes(p.status);
 // Yahoo!ショッピングは、拡張機能がヤフオクの購入確認の続きで読む（依頼の accounts には入らない）。まとめて1つと数え、ヤフオクのあるChromeが全部終わったら終了にする。
 // 依頼の accounts に足すと、拡張機能の登録アカウントとの照合が合わず同期が止まるため、数えるのは表示だけ。
 const shopping=profiles.filter(p=>p.accounts.some(a=>a.startsWith('auctions-')));
 const total=profiles.reduce((n,p)=>n+p.accounts.length,0)+(shopping.length?1:0),finished=profiles.filter(ended).reduce((n,p)=>n+p.accounts.length,0)+(shopping.length&&shopping.every(ended)?1:0);
 const imported=profiles.reduce((n,p)=>n+(p.result.imported||0),0),problems=profiles.filter(p=>p.status==='failed'||p.status==='expired');
 const note=problems.map(p=>p.status==='expired'?'Chromeが応答せず同期期限を過ぎました。別PCのChromeを確認してください。':p.result.note||'取得を停止しました。確認タスクを確認してください。').filter((v,i,a)=>a.indexOf(v)===i).join(' ');
 return {active,fingerprint:JSON.stringify(profiles.map(p=>[p.profileId,p.status,p.result])),message:!profiles.length?'':active?'フリマサイトと同期中（'+finished+'/'+total+'アカウント終了・追加'+imported+'件）。別の処理中やChromeが閉じている場合は待機します。':problems.length?'同期の一部が停止しました（追加'+imported+'件）。'+note:'同期完了（'+total+'アカウント・追加'+imported+'件）'};
}
