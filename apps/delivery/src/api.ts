import {sessionRead,stablePhotoUrls,invalidateReadCache,sellerShippingError,makePhotoThumb,uploadPhotoThumb,photoThumbPath} from '@bussan/shared';
import { getSupabase, PHOTO_BUCKET, staffDisplayName, deliveryStaffOptions } from '@bussan/shared';
import type { DeliveryReturnRequestTask, DeliveryTask, ItemComment, ItemCondition, ItemStatus, Staff } from '@bussan/shared';

export async function completeDeliveryWork(itemId:string,date:string):Promise<void>{
 const {error}=await getSupabase().rpc('complete_delivery_work',{p_item_id:itemId,p_on:date});
 if(error)throw error;
}

export async function fetchAmazonFeed(): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await getSupabase().from('v_amazon_listing_feed').select('*')
      .order('item_id').range(from, from + 499);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < 500) return rows;
  }
}

/**
 * 納品担当アプリは app.items を直接 UPDATE しない。
 * RLS で自分の担当行しか見えないうえ、更新は RPC 経由に限定されている。
 */

export async function fetchMyTasks(includeAssignees = false): Promise<DeliveryTask[]> {
  const rows: DeliveryTask[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await getSupabase().from('v_delivery_tasks').select('*')
      .order('purchased_at', { ascending: false, nullsFirst: false })
      .order('lot_seq', { ascending: false }).order('id').range(offset, offset + 499);
    if (error) throw error;
    rows.push(...(data ?? []) as DeliveryTask[]);
    if ((data?.length ?? 0) < 500) return hydrateDeliveryTasks(rows, includeAssignees);
  }
}

export async function fetchReturnRequestTasks(): Promise<DeliveryReturnRequestTask[]> {
  const { data, error } = await getSupabase().from('v_delivery_return_request_tasks').select('*')
    .order('lot_seq', { ascending: true }).order('sku', { ascending: true });
  if (error) throw error;
  return (data ?? []) as DeliveryReturnRequestTask[];
}

export async function completeReturnRequestTask(taskId: string): Promise<void> {
  const { error } = await getSupabase().rpc('complete_delivery_return_request_task', { p_task_id: taskId });
  if (error) throw error;
}

async function hydrateDeliveryTasks(tasks: DeliveryTask[], includeAssignees: boolean): Promise<DeliveryTask[]> {
  const loadNames = async () => {
    const names = new Map<string, string>();
    if (!includeAssignees) return names;
    const ids = [...new Set(tasks.flatMap(task => task.deliverer_id ? [task.deliverer_id] : []))];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const { data, error } = await getSupabase().from('staff').select('id,code,name,display_name').in('id',ids.slice(offset,offset+100));
      if (error) throw error;
      for (const person of data ?? []) names.set(person.id,staffDisplayName(person));
    }
    return names;
  };
  const [rows, names] = await Promise.all([tasks, loadNames()]);
  return rows.map(task => includeAssignees ? { ...task, deliverer_name: names.get(task.deliverer_id ?? '') ?? null } : task);
}

export interface DeliveryItemNotice {
  item_id: string;
  lot_seq: number;
  reply_at: string | null;
  photo_at: string | null;
}

export async function fetchDeliveryItemNotices(): Promise<DeliveryItemNotice[]> {
  const { data, error } = await getSupabase().rpc('list_delivery_item_notices');
  if (error) throw error;
  return (data ?? []) as DeliveryItemNotice[];
}

export async function markDeliveryItemNoticesRead(notice: DeliveryItemNotice): Promise<void> {
  const { error } = await getSupabase().rpc('mark_item_notices_read', {
    p_item_id: notice.item_id, p_reply_through: notice.reply_at, p_photo_through: notice.photo_at,
  });
  if (error) throw error;
}

export async function completeDeliveryNotice(noticeId: string, itemId: string): Promise<void> {
  const {error} = await getSupabase().rpc('complete_delivery_notice', {p_notice_id:noticeId,p_item_id:itemId});
  if (error) throw error;
}

export async function saveDeliveryDescription(itemId: string, input: {
  condition: ItemCondition | null; accessories: string; description: string; template: string | null; year: number | null;
}) {
  const { error } = await getSupabase().rpc('save_delivery_description', {
    p_item_id: itemId, p_condition: input.condition, p_accessories: input.accessories,
    p_description: input.description, p_template: input.template, p_manufacture_year: input.year,
  });
  if (error) throw error;
}

export async function fetchTask(id: string, includeAssignees = false): Promise<DeliveryTask | null> {
  const { data, error } = await getSupabase()
    .from('v_delivery_tasks')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data ? (await hydrateDeliveryTasks([data as DeliveryTask], includeAssignees))[0] ?? null : null;
}

/** SKU 直打ち / スキャンから 1 件引く */
export async function findBySku(sku: string): Promise<{ id: string } | null> {
  const { data, error } = await getSupabase().rpc('find_by_sku', { p_sku: sku });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return (row as { id: string }) ?? null;
}

export async function recordListingPhotoUpload(itemId: string) {
  const { error } = await getSupabase().rpc('set_delivery_listing_progress', {
    p_item_id: itemId,
    p_done: null,
  });
  if (error) throw new Error(error.message);
}

export async function setDeliveryProgress(itemId: string, step: 'inspection' | 'listing' | 'packed' | 'shipped', done: boolean, date?: string) {
  const { error } = await getSupabase().rpc('set_delivery_progress', {
    p_item_id: itemId, p_step: step, p_done: done, p_on: date ?? null,
  });
  if (error) throw error;
}

export async function reportItemMalfunction(itemId: string, comment: string) {
  const { error } = await getSupabase().rpc('report_item_malfunction', {
    p_item_id: itemId, p_comment: comment,
  });
  if (error) throw error;
}

export async function updateDeliveryFields(itemId: string, fields: {
  accessories?: string;
  condition?: ItemCondition;
  tracking_no?: string;
  memo?: string;
}) {
  const { error } = await getSupabase().rpc('update_delivery_fields', {
    p_item_id: itemId,
    p_accessories: fields.accessories ?? null,
    p_condition: fields.condition ?? null,
    p_tracking_no: fields.tracking_no ?? null,
    p_memo: fields.memo ?? null,
  });
  if (error) throw error;
}

export async function fetchComments(itemId: string): Promise<ItemComment[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('item_comments')
    .select('id,item_id,author_id,body,created_at,task_kind,task_completed_at,item_comment_photos(id,storage_path,sort_order)')
    .eq('item_id', itemId).order('created_at');
  if (error) throw error;
  const rows = (data ?? []) as Array<ItemComment & { item_comment_photos?: { id: string; storage_path: string; sort_order: number }[] }>;
  const attachments = rows.flatMap(row => (row.item_comment_photos ?? []).map(photo => ({ ...photo, item_comment_id: row.id })));
  const { data: signed, error: signError } = attachments.length
    ? await sb.storage.from(PHOTO_BUCKET).createSignedUrls(attachments.map(photo => photo.storage_path), 3600)
    : { data: [], error: null };
  if (signError) throw signError;
  return rows.map(row => ({
    ...row,
    photos: attachments.filter(photo => photo.item_comment_id === row.id).sort((a,b) => a.sort_order - b.sort_order)
      .flatMap(photo => {
        const url = signed?.[attachments.indexOf(photo)]?.signedUrl;
        return url ? [{ id: photo.id, url }] : [];
      }),
  }));
}
export async function postComment(itemId: string, authorId: string, body: string) {
  const { error } = await getSupabase()
    .from('item_comments')
    .insert({ item_id: itemId, author_id: authorId, body });
  if (error) throw error;
}

export async function preparePhotoForUpload(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) throw new Error('画像ファイルを選択してください。');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('この写真形式を読み込めません。端末のカメラ設定をJPEGにするか、写真をJPEG形式で保存してから追加してください。');
  }
  try {
    // 1600px is enough for Amazon zoom and model-label reading, and keeps Storage within the free plan.
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('写真を変換できません。ページを再読み込みしてもう一度お試しください。');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const toJpeg = (quality: number) => new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('写真をJPEG形式へ変換できませんでした。')), 'image/jpeg', quality);
    });
    let blob = await toJpeg(0.8);
    if (blob.size > 5 * 1024 * 1024) blob = await toJpeg(0.68);
    if (blob.size > 8 * 1024 * 1024) throw new Error('写真の容量を小さくできませんでした。端末で写真を小さくしてから追加してください。');
    const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'photo';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}

export async function fetchProductMaker(asin: string | null): Promise<string> {
  if (!asin) return '';
  // 2026-12-05 同じASINの商品が管理者ごとにあることがある。有効な商品を先に、メーカーが入っている1件を使う。
  const { data, error } = await getSupabase().from('products').select('maker').eq('asin', asin)
    .not('maker', 'is', null).order('is_active', { ascending: false }).order('created_at').limit(1);
  if (error) throw error;
  const maker = data?.[0]?.maker;
  return typeof maker === 'string' ? maker.trim() : '';
}

export interface MarketplaceMessage {
  id: string;
  author: string | null;
  author_role: 'self' | 'other' | 'unknown';
  body: string;
  sent_at: string | null;
}
export interface MarketplaceMessageRequest {
  id: string;
  body: string;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'uncertain';
  requested_at: string;
  sent_at: string | null;
  result_note: string | null;
}
export interface MarketplaceConversation {
  messages: MarketplaceMessage[];
  outbox: MarketplaceMessageRequest[];
  first_app_sent_at?: string | null;
  sync?: { id: string; status: 'queued' | 'processing' | 'completed' | 'failed'; result_note?: string | null } | null;
  expired?: boolean;
}

export async function fetchMarketplaceConversation(itemId: string): Promise<MarketplaceConversation> {
  const { data, error } = await getSupabase().rpc('read_marketplace_messages', { p_item_id: itemId });
  if (error) throw error;
  return (data ?? { messages: [], outbox: [] }) as MarketplaceConversation;
}

export async function queueMarketplaceMessage(itemId: string, body: string): Promise<string> {
  const { data, error } = await getSupabase().rpc('queue_marketplace_message', { p_item_id: itemId, p_body: body });
  if (error) throw error;
  return data as string;
}

export async function requestMarketplaceMessageSync(itemId: string): Promise<string> {
  const { data, error } = await getSupabase().rpc('queue_marketplace_message_sync', { p_item_id: itemId });
  if (error) throw error;
  return data as string;
}

export async function uploadPhoto(sku: string, itemId: string, staffId: string, originalFile: File, purpose: 'product'|'packing' = 'product') {
  invalidatePhotoReads();
  try {
  const sb = getSupabase();
  const file = await preparePhotoForUpload(originalFile);
  const path = `${sku}/${crypto.randomUUID()}.jpg`;

  const { error: upErr } = await sb.storage.from(PHOTO_BUCKET).upload(path, file, {
    cacheControl: '3600',
    contentType: 'image/jpeg',
    upsert: false,
  });
  if (upErr) throw upErr;
  // The small list version is made from the same prepared photo. If it fails, the photo is
  // still saved and lists make the small version later from the shown image.
  const thumbPath = await uploadThumbFor(path, file);

  try {
    const { error } = await sb.from('item_photos').insert({
      item_id: itemId,
      storage_path: path,
      uploaded_by: staffId,
      photo_kind: purpose,
      ...(thumbPath ? { thumb_path: thumbPath } : {}),
    });
    if (error) throw error;
  } catch (error) {
    await sb.storage.from(PHOTO_BUCKET).remove(thumbPath ? [path, thumbPath] : [path]).catch(() => undefined);
    throw error;
  }
  return path;
  } finally {invalidatePhotoReads();}
}
// Photo files never change at a path (new photos get a new path), so only the list is re-read.
// Keeping the other photos' display URLs lets the browser reuse what it already downloaded
// instead of downloading every remaining photo again after each add/delete.
function invalidatePhotoReads(){invalidateReadCache('photo-list:');}
async function uploadThumbFor(path: string, file: Blob): Promise<string | null> {
  const thumbPath = photoThumbPath(path);
  if (!thumbPath || typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const blob = await makePhotoThumb(bitmap, bitmap.width, bitmap.height);
      return (await uploadPhotoThumb(thumbPath, blob)) ? thumbPath : null;
    } finally { bitmap.close(); }
  } catch { return null; }
}
export interface ItemPhoto {
  id: string;
  url: string;
  canDelete?: boolean;
  /** Small list version (long edge 400px). Missing for older photos until one is made. */
  thumbUrl?: string;
  /** Where the small version should go when it does not exist yet. */
  thumbPath?: string;
}

export interface ArchivedPhotos { count: number; driveFolderUrl: string | null }
// Photos of items sold more than 30 days ago are kept only in Google Drive.
const archivedPhotos = new Map<string, ArchivedPhotos>();
export function archivedPhotoInfo(itemId: string, purpose: 'product'|'packing' = 'product'): ArchivedPhotos | null {
  const info = archivedPhotos.get(itemId + ':' + purpose);
  return info && info.count > 0 ? info : null;
}
export async function fetchPhotoUrls(itemId: string, purpose: 'product'|'packing' = 'product'): Promise<ItemPhoto[]> {
 return sessionRead('photo-list:'+itemId+':'+purpose,0,async user=>{
  const { data, error } = await getSupabase().functions.invoke('delivery-photo-drive', { body: { itemId, action: 'list', purpose } });
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || error.message);
  }
  if (!Array.isArray(data?.photos)) throw new Error('同じ通番号の写真を取得できませんでした。');
  const archived = data?.archived;
  archivedPhotos.set(itemId + ':' + purpose, {
    count: Number.isSafeInteger(archived?.count) ? archived.count : 0,
    driveFolderUrl: typeof archived?.driveFolderUrl === 'string' && archived.driveFolderUrl.startsWith('https://drive.google.com/') ? archived.driveFolderUrl : null,
  });
  return stablePhotoUrls(user,data.photos as ItemPhoto[]);
 });
}

/**
 * Freshly signed URLs for a listing job. The extension downloads them later (queue delays,
 * retries), so a display URL reused from the cache (possibly 2.5 hours old) is never sent.
 * The extension runs in another browser, so this costs no extra photo download here.
 */
export async function listingPhotoUrls(itemId: string, ids: string[]): Promise<string[]> {
  const { data, error } = await getSupabase().functions.invoke('delivery-photo-drive', { body: { itemId, action: 'list', purpose: 'product' } });
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || error.message);
  }
  const photos = Array.isArray(data?.photos) ? data.photos as ItemPhoto[] : null;
  if (!photos) throw new Error('出品する写真を取得できませんでした。');
  return ids.map(id => {
    const photo = photos.find(value => value.id === id);
    if (!photo) throw new Error('出品する写真が変更されています。写真を選び直してください。');
    return photo.url;
  });
}

// 2026-12-09（通信量の削減）：写真の自動判定は、同じ写真の組（photoKey）なら結果が変わらないので6時間使い回す。
// 5分だと画面を開き直すたびに原寸の写真を全部読み直していた（写真を足す・消すと photoKey が変わり読み直す）。
const PHOTO_AI_READ_TTL=6*60*60*1000;
export async function fetchPhotoManufactureYear(itemId: string, photoKey: string): Promise<number | null> {
  return sessionRead('photo-manufacture-year:'+itemId+':'+photoKey,PHOTO_AI_READ_TTL,async () => {
    const {data,error}=await getSupabase().functions.invoke('delivery-photo-drive',{
      body:{itemId,action:'manufacture-year',purpose:'product'},
    });
    if(error)throw error;
    return Number.isInteger(data?.year)&&data.year>=1900&&data.year<=new Date().getFullYear()?data.year:null;
  });
}

export async function fetchListingPhotoAnalysis(itemId:string, photoKey:string, accessoryChoices:string[]) {
  return sessionRead('listing-photo-analysis:'+JSON.stringify([itemId,photoKey,accessoryChoices]),PHOTO_AI_READ_TTL,async () => {
    const {data,error}=await getSupabase().functions.invoke('delivery-photo-drive',{
      body:{itemId,action:'listing-analysis',accessoryChoices},
    });
    if(error)throw error;
    return data as import('./listingPhotoOrder').ListingPhotoAnalysis;
  });
}

export async function deletePhoto(photoId: string): Promise<void> {
  invalidatePhotoReads();
  try {
  const { data, error } = await getSupabase().functions.invoke('delivery-photo-delete', { body: { photoId } });
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || error.message);
  }
  if (data?.deleted !== true) throw new Error('写真の削除結果を確認できません。');
  } finally {invalidatePhotoReads();}
}

export async function reflectOriginalProductPhotos(itemId: string): Promise<{ added: number; total: number; sourceSerial: string }> {
  invalidatePhotoReads();
  try {
  const { data, error } = await getSupabase().functions.invoke('delivery-photo-drive', { body: { itemId, action: 'reflect', purpose: 'product' } });
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || error.message);
  }
  if (!data || typeof data.added !== 'number' || typeof data.total !== 'number' || typeof data.sourceSerial !== 'string') throw new Error('写真の反映結果を確認できません。');
  return data;
  } finally {invalidatePhotoReads();}
}

export interface PhotoReviewState {
  rejected_at?: string | null;
  rejection_reason?: string | null;
  submitted_at: string;
  approved_at: string | null;
  exported_photo_count: number;
}

export async function fetchPhotoReview(itemId: string): Promise<PhotoReviewState | null> {
  const { data, error } = await getSupabase().from('photo_reviews')
    .select('submitted_at,approved_at,exported_photo_count,rejected_at,rejection_reason').eq('item_id', itemId).maybeSingle();
  if (error) throw error;
  return data as PhotoReviewState | null;
}

export async function fetchPhotoReviewPolicy(): Promise<boolean> {
  const { data, error } = await getSupabase().rpc('photo_review_enforced');
  if (error) throw error;
  return data === true;
}

function announceReturnTaskChange(){if(typeof window!=='undefined'&&typeof window.dispatchEvent==='function')window.dispatchEvent(new Event('delivery-return-tasks-changed'));}

export async function addPhotosToDrive(itemId: string, purpose: 'product'|'packing' = 'product'): Promise<{ added: number; total: number }> {
  invalidatePhotoReads();
  try {
  // 2026-12-20（2644）：混雑中の一時的な失敗（401など）で写真確認への提出が抜けないよう、少し待って自動でやり直す。
  // 保存済みの写真はサーバーが見分けるので、やり直しても二重には保存されない。応答が来ない失敗は処理中かもしれないのでやり直さない。
  let { data, error } = await getSupabase().functions.invoke('delivery-photo-drive', { body: { itemId, purpose } });
  for (const delay of [3000, 10000]) {
    if (!error || ![401, 429, 500, 502, 503].includes(error.context?.status)) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    ({ data, error } = await getSupabase().functions.invoke('delivery-photo-drive', { body: { itemId, purpose } }));
  }
  if (error) {
    const message = await error.context?.json?.().then((body: { error?: string }) => body.error).catch(() => null);
    throw new Error(message || error.message);
  }
  if (!data || typeof data.total !== 'number') throw new Error('Googleドライブの保存結果を確認できません。');
  announceReturnTaskChange();
  return data;
  } finally {invalidatePhotoReads();}
}

export type InventoryStaff = Pick<Staff, 'id' | 'code' | 'name' | 'display_name' | 'role' | 'roster_order' | 'assignable' | 'inventory_purchaser'>;

export async function fetchInventoryStaff(): Promise<InventoryStaff[]> {
  const { data, error } = await getSupabase().from('staff').select('id,code,name,display_name,role,roster_order,assignable,inventory_purchaser')
    .eq('is_active', true).order('code');
  if (error) throw error;
  return data ?? [];
}

export async function fetchDeliveryStaff(): Promise<InventoryStaff[]> {
  return deliveryStaffOptions(await fetchInventoryStaff());
}

export const fetchSpareOwners = fetchDeliveryStaff;

export async function setInventoryWorkflow(itemId:string,status:ItemStatus):Promise<void>{
 const {error}=await getSupabase().rpc('set_inventory_workflow',{p_item_id:itemId,p_status:status});
 if(error)throw error;
}

export async function performInventoryAction(task:Pick<DeliveryTask,'id'|'status'>,action:import('@bussan/shared').InventoryAction,note?:string,requestId=crypto.randomUUID()):Promise<void>{
 const {error}=await getSupabase().rpc('perform_inventory_action',{p_item_id:task.id,p_action:action,p_expected_status:task.status,p_note:note??null,p_request_id:requestId});
 if(error)throw error;
 announceReturnTaskChange();
}
/** 結び付いた付属品の検品完了・取消。本体の状態や受取評価は動かさない。 */
export async function setAccessoryInspection(itemId:string,done:boolean):Promise<void>{
 const {error}=await getSupabase().rpc('set_accessory_inspection',{p_item_id:itemId,p_done:done});
 if(error)throw error;
}
/** 受取の前に追跡番号が要るのに空のもの（本体と、結び付いた付属品）。追跡番号のない発送は入らない。 */
export interface ReceiveMissingTracking {item_id:string;sku:string;title:string;is_accessory:boolean}
export async function fetchReceiveMissingTracking(itemId:string):Promise<ReceiveMissingTracking[]>{
 const {data,error}=await getSupabase().rpc('receive_missing_tracking',{p_item_id:itemId});
 if(error)throw error;
 return (data??[]) as ReceiveMissingTracking[];
}
/** 受取の確認画面で入れた追跡番号の保存と受取を1回で行う（受取できなければ番号も保存しない）。 */
export async function receiveInventoryItem(task:Pick<DeliveryTask,'id'|'status'>,tracking:Record<string,string>,requestId:string):Promise<void>{
 const {error}=await getSupabase().rpc('receive_inventory_item',{p_item_id:task.id,p_expected_status:task.status,p_tracking:tracking,p_request_id:requestId});
 if(error)throw error;
 announceReturnTaskChange();
}
export interface AmazonListingResult {verified:boolean;state:string;note:string;offerVerified?:boolean;requestId?:string;workCompletedOn?:string;verifiedAt?:string;}
export async function fetchAmazonListingPending(itemId:string):Promise<{requestId:string;date:string;photoIds:string[];state:string;verifiedAt:string|null;sku:string;asin:string;price:number;followedPrice:number|null;condition:string;salesChannel:string;description:string}|null>{
 const {data,error}=await getSupabase().from('amazon_listing_submissions').select('request_id,work_completed_on,photo_ids,state,verified_at,sku,asin,price,followed_price,item_condition,sales_channel,description').eq('item_id',itemId).in('state',['submitting','accepted','uncertain','verified']).order('created_at',{ascending:false}).limit(1).maybeSingle();
 if(error)throw error;
 return data?{requestId:data.request_id,date:data.work_completed_on,photoIds:data.photo_ids??[],state:data.state,verifiedAt:data.verified_at,sku:data.sku,asin:data.asin,price:data.price,followedPrice:data.followed_price??null,condition:data.item_condition,salesChannel:data.sales_channel,description:data.description}:null;
}
// 危険物などでFBAに送れない商品を、出品前に自己発送へ切り替える（管理者のみ）。
export async function switchAmazonToSelf(itemId:string,expectedSku:string):Promise<{salesChannel:string}>{
 const {data,error}=await getSupabase().functions.invoke('amazon-self-switch',{body:{itemId,expectedSku}});
 if(error){const result=error.context instanceof Response?await error.context.json().catch(()=>null):null;throw new Error(result?.error||'自己発送への切り替え結果を確認できませんでした。');}
 if(!data?.switched)throw new Error('自己発送への切り替え結果が不正です。');return data;
}
export type AmazonBattery={count:number;weightGrams:number};
/** 出品に電池の数・重量の入力が要るか（商品リストの登録時と週1回の見直しで確かめた結果）と、前に入れた値。 */
export async function fetchAmazonBattery(asin:string):Promise<{needed:boolean;saved:AmazonBattery|null}>{
 const {data,error}=await getSupabase().rpc('amazon_battery_status',{p_asin:asin});
 if(error)throw error;return{needed:data?.needed===true,saved:data?.count?{count:data.count,weightGrams:Number(data.weightGrams)}:null};
}
/** 値が無いとき、その場で自動で決める（決められなければ null。担当者が入れる）。 */
export async function suggestAmazonBattery(itemId:string):Promise<AmazonBattery|null>{
 const {data,error}=await getSupabase().functions.invoke('amazon-listing-submit',{body:{action:'battery-suggest',itemId}});
 if(error)throw error;return data?.battery?.count?{count:data.battery.count,weightGrams:Number(data.battery.weightGrams)}:null;
}
export async function submitAmazonListing(itemId:string,date:string,requestId:string,photoIds:string[],expected?:{sku:string;price:number},resume=false,battery?:AmazonBattery):Promise<AmazonListingResult>{
 const {data,error}=await getSupabase().functions.invoke('amazon-listing-submit',{body:{action:resume?'resume':'submit',itemId,workCompletedOn:date,requestId,photoIds,expectedSku:expected?.sku,expectedPrice:expected?.price,...(battery?{battery}:{})}});
 if(error){const result=error.context instanceof Response?await error.context.json().catch(()=>null):null;throw Object.assign(new Error(result?.error||'Amazonの登録結果を取得できませんでした。'),{status:error.context instanceof Response?error.context.status:undefined,batteryNeeded:result?.batteryNeeded===true});}
 if(!data||typeof data.verified!=='boolean')throw new Error('Amazonの登録結果が不正です。');return data;
}

export async function completeSupplierReturn(itemId: string, date: string, trackingNumber: string, requestId: string): Promise<void> {
 const { error } = await getSupabase().rpc('complete_supplier_return', {
  p_item_id: itemId, p_work_completed_on: date, p_tracking_no: trackingNumber, p_request_id: requestId,
 });
 if(error)throw error;
 announceReturnTaskChange();
}
export async function completeDeliveryCompensation(itemId:string,requestId:string):Promise<void>{
 const {error}=await getSupabase().rpc('complete_delivery_compensation',{p_item_id:itemId,p_request_id:requestId});
 if(error)throw error;announceReturnTaskChange();
}
export type ReportAttachment={id:string;file:File};
export async function submitMalfunctionReport(task:Pick<DeliveryTask,'id'|'status'>,note:string,requestId:string,photos:ReportAttachment[],hasPhysicalDamage?:boolean):Promise<void>{
 if((photos.length<1&&hasPhysicalDamage===undefined)||photos.length>10)throw new Error('写真は1〜10枚で指定してください。');
 const reportNote=hasPhysicalDamage?[note.trim(),'はそんがあります。'].filter(Boolean).join('\n'):note;
 if(reportNote.length>2000)throw new Error('報告内容を短くしてください。');
 const sb=getSupabase();
 for(let index=0;index<photos.length;index++){
  const photo=photos[index]!;const file=await preparePhotoForUpload(photo.file);
  if(file.size>8*1024*1024)throw new Error('写真1枚が8MBを超えています。');
  const body=new FormData();body.set('itemId',task.id);body.set('requestId',requestId);body.set('photoId',photo.id);body.set('sortOrder',String(index));body.set('file',file);
  const {data,error}=await sb.functions.invoke('malfunction-report-photos',{body});
  if(error||data?.error)throw new Error(data?.error||error?.message||'報告写真を保存できませんでした。');
  if(data?.id!==photo.id)throw new Error('報告写真の保存結果を確認できませんでした。');
 }
 const {error}=await sb.rpc(hasPhysicalDamage===undefined?'submit_malfunction_report':'report_item_with_damage',{p_item_id:task.id,p_expected_status:task.status,p_note:reportNote,p_request_id:requestId,p_photo_ids:photos.map(photo=>photo.id),...(hasPhysicalDamage===undefined?{}:{p_has_physical_damage:hasPhysicalDamage})});
 if(error)throw error;
 announceReturnTaskChange();
}
export interface SellerOperation {id:string;kind:string;trade_key?:string|null;status:'queued'|'running'|'succeeded'|'failed'|'uncertain';result:Record<string,unknown>;created_at:string;finished_at?:string|null;}
export interface SellerContext {photo_review_approved?:boolean;revision:string;listing_account_id?:string|null;assignee?:string|null;yahoo_listing_shipping?:import('@bussan/shared').YahooListingShipping|null;package_size?:import('@bussan/shared').PackageSize|null;shipping_defaults?:Partial<Pick<import('@bussan/shared').SellerDraft,'shippingMethod'|'size'|'weightKg'|'dropoff'|'category'>>|null;listing:{external_id:string;url:string;trade_key:string|null}|null;yahoo_shipping_wait?:YahooShippingWait|null;operations:SellerOperation[];}
/** ヤフオクの発送コードの支払い待ち（DB app.yahoo_shipping_wait_state）。active=自動で確認を続けている。 */
export interface YahooShippingWait {first_at:string;last_at:string;until:string;window_open:boolean;packed:boolean;active:boolean;}
export async function fetchSellerContext(itemId:string):Promise<SellerContext>{
 const {data,error}=await getSupabase().rpc('seller_operation_context',{p_item_id:itemId});if(error)throw error;return data as SellerContext;
}
/** メルカリの出品カテゴリの自動判定（2026-12-11）。前に出品したカテゴリ、またはメルカリの同じ型番の出品の多数決。決まらなければ null。 */
export interface MercariListingCategory {id:number;name:string;path:string;trail:{id:number;name:string}[];source:'listing'|'market';}
export async function fetchMercariListingCategory(itemId:string):Promise<MercariListingCategory|null>{
 const {data,error}=await getSupabase().rpc('listing_mercari_category',{p_item_id:itemId});if(error)throw error;
 const value=data as MercariListingCategory|null;
 return value&&Number.isInteger(value.id)&&Array.isArray(value.trail)&&value.trail.length>0&&value.trail.at(-1)?.id===value.id?value:null;
}
// 2026-12-11 ユーザー指示：ヤフオクの出品カテゴリも自動で決める（決まらないときは null）。
export interface YahooListingCategory {id:number;name:string;path:string;trail:{id:number;name:string}[];source:'listing'|'market';}
export async function fetchYahooListingCategory(itemId:string):Promise<YahooListingCategory|null>{
 const {data,error}=await getSupabase().rpc('listing_yahoo_category',{p_item_id:itemId});if(error)throw error;
 const value=data as YahooListingCategory|null;
 return value&&Number.isSafeInteger(value.id)&&Array.isArray(value.trail)&&value.trail.length>0&&value.trail.at(-1)?.id===value.id&&typeof value.path==='string'?value:null;
}
export type MercariShippingHandoffState = 'pending' | 'confirmed' | 'notified';
export async function mercariShippingHandoff(itemId: string, tradeKey: string, confirm = false): Promise<MercariShippingHandoffState> {
 const {data,error}=await getSupabase().rpc('mercari_shipping_handoff',{
  p_item_id:itemId,p_trade_key:tradeKey,p_confirm:confirm,
 });
 if(error)throw error;
 if(data!=='pending'&&data!=='confirmed'&&data!=='notified')throw new Error('荷物の引き渡し記録を確認できませんでした。');
 return data;
}
export async function requestListingResultCheck(itemId:string,listingUrl=''):Promise<string>{
 const {data,error}=await getSupabase().rpc('request_listing_result_check',{p_item_id:itemId,p_listing_url:listingUrl.trim()||null});if(error)throw error;return data as string;
}
export async function queueSellerOperation(itemId:string,kind:string,payload:Record<string,unknown>,requestId:string):Promise<string>{
 if(['shipping_code','register_package'].includes(kind)){const issue=sellerShippingError(payload);if(issue)throw new Error(issue);}
 const {data,error}=await getSupabase().rpc('queue_seller_operation',{p_item_id:itemId,p_kind:kind,p_payload:payload,p_request_id:requestId});if(error)throw error;return data as string;
}
export async function retryUncertainShippingCode(itemId:string,payload:Record<string,unknown>,requestId:string):Promise<string>{
 const issue=sellerShippingError(payload);if(issue)throw new Error(issue);
 const {data,error}=await getSupabase().rpc('retry_uncertain_shipping_code',{p_item_id:itemId,p_payload:payload,p_request_id:requestId});if(error)throw error;return data as string;
}
export async function fetchSupplierConversation(itemId:string):Promise<MarketplaceConversation&{account_id?:string|null}>{
 const {data,error}=await getSupabase().rpc('supplier_conversation',{p_item_id:itemId});if(error)throw error;return data;
}
export async function queueSupplierOperation(itemId:string,kind:'read'|'send',accountId:string,requestId:string,body:string|null=null):Promise<string>{
 const {data,error}=await getSupabase().rpc('queue_supplier_operation',{p_item_id:itemId,p_kind:kind,p_body:body,p_account_id:accountId,p_request_id:requestId});if(error)throw error;return data;
}
export async function fetchSupplierOperation(id:string):Promise<{status:string;note?:string|null}>{
 const {data,error}=await getSupabase().rpc('read_supplier_operation',{p_id:id});if(error)throw error;return data;
}
export async function fetchSellerOperation(id:string):Promise<{status:string;note?:string|null}>{
 const {data,error}=await getSupabase().rpc('read_seller_operation',{p_id:id});if(error)throw error;return data;
}

export async function generateListingKeywords(input: { itemId:string; target:'mercari'|'yahoo-auction'; title:string; category:string; manufacturer:string; force?:boolean }): Promise<{keywords:string;previous:string[];cached:boolean}> {
  const {data,error}=await getSupabase().functions.invoke('listing-ai-keywords',{body:input});
  if(error){
    const message=await error.context?.json?.().then((body:{error?:string})=>body.error).catch(()=>null);
    throw new Error(message||'AI生成に接続できませんでした。説明文はそのまま保存できます。');
  }
  if(typeof data?.keywords!=='string'||!data.keywords.trim())throw new Error('生成結果を確認できません。');
  return {keywords:data.keywords,previous:Array.isArray(data.previous)?data.previous.filter((v:unknown)=>typeof v==='string'):[],cached:data.cached===true};
}

/** 2026-12-18：仕入担当者からのコメント（2026-12-20：動作不良の報告・納品担当者のコメント・報告の写真も）を Gemini で読み、購入者向けの説明文に入れる文を返す。コメントはサーバーで読む。 */
export async function generateListingMemoNotes(input: { itemId:string; category:string }): Promise<{lines:string[];previous:string[];cached:boolean;photosUnread:boolean}> {
  const {data,error}=await getSupabase().functions.invoke('listing-memo-notes',{body:input});
  if(error){
    const message=await error.context?.json?.().then((body:{error?:string})=>body.error).catch(()=>null);
    throw new Error(message||'コメントの読み取りに接続できませんでした。説明文はそのまま保存できます。');
  }
  if(!Array.isArray(data?.lines))throw new Error('コメントの読み取り結果を確認できません。');
  const strings=(value:unknown)=>Array.isArray(value)?value.filter((v:unknown):v is string=>typeof v==='string'):[];
  return {lines:strings(data.lines),previous:strings(data.previous),cached:data.cached===true,photosUnread:data.photosUnread===true};
}

/** 動作不良の報告と取引メッセージから、出品者への返品・返金のお願い文をAI（Gemini）で下書きする。送信はしない。 */
export async function generateReturnMessage(itemId: string): Promise<string> {
  const {data,error}=await getSupabase().functions.invoke('marketplace-return-message',{body:{itemId}});
  if(error){
    const message=await error.context?.json?.().then((body:{error?:string})=>body.error).catch(()=>null);
    throw new Error(message||'AIに接続できませんでした。メッセージは手で入力できます。');
  }
  if(typeof data?.message!=='string'||!data.message.trim())throw new Error('作成結果を確認できません。');
  return data.message;
}
