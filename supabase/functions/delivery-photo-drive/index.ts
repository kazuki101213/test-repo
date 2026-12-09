import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { readManufactureYear } from './manufacture-year.ts';
import { analyzeListingPhotos } from './listing-photos.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: cors });
class RequestError extends Error { constructor(readonly status: number, message: string) { super(message); } }
type Photo = { id: string; item_id: string; storage_path: string; drive_file_id: string | null; uploaded_by: string | null; created_at?: string; photo_kind?: 'product'|'packing'; archived_at?: string | null; thumb_path?: string | null };
// Same rule as app.item_photo_thumb_path: sku/uuid.jpg -> sku/thumbs/uuid.jpg
export const thumbPathFor = (storagePath: string) => /^[^/]+(\/[^/]+)*\/[^/]+$/.test(storagePath) ? storagePath.replace(/\/([^/]+)$/, '/thumbs/$1') : null;
type DriveFile = { id: string; name?: string; parents?: string[] };

async function allRows<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await read(from, from + 499);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < 500) return rows;
  }
}

async function moveToFolder(token: string, fileId: string, folderId: string): Promise<void> {
  const file = await drive<DriveFile>(token, `files/${encodeURIComponent(fileId)}?fields=id,parents`);
  if (file.parents?.includes(folderId)) return;
  const query = new URLSearchParams({ addParents: folderId, fields: 'id' });
  if (file.parents?.length) query.set('removeParents', file.parents.join(','));
  await drive(token, `files/${encodeURIComponent(fileId)}?${query}`, { method: 'PATCH' });
}

async function googleToken(): Promise<string> {
  const clientId = Deno.env.get('GOOGLE_DRIVE_CLIENT_ID');
  const clientSecret = Deno.env.get('GOOGLE_DRIVE_CLIENT_SECRET');
  const refreshToken = Deno.env.get('GOOGLE_DRIVE_REFRESH_TOKEN');
  if (!clientId || !clientSecret || !refreshToken) {
    throw new RequestError(503, 'Googleドライブの接続設定が未完了です。管理者に連絡してください。');
  }
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  if (!response.ok) throw new RequestError(502, 'Googleドライブの認証を更新できません。管理者に再接続を依頼してください。');
  const body = await response.json();
  if (typeof body.access_token !== 'string') throw new RequestError(502, 'Googleドライブの認証応答が不正です。');
  return body.access_token;
}

async function drive<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`https://www.googleapis.com/drive/v3/${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, ...init?.headers },
  });
  if (!response.ok) throw new RequestError(502, `Googleドライブへの保存に失敗しました（HTTP ${response.status}）。`);
  return await response.json() as T;
}

async function findFolder(token: string, parent: string, name: string): Promise<string | null> {
  const safeName = name.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
  const query = new URLSearchParams({
    q: `'${parent}' in parents and name = '${safeName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: 'files(id,name)', pageSize: '100',
  });
  const result = await drive<{ files?: DriveFile[] }>(token, `files?${query}`);
  return result.files?.[0]?.id ?? null;
}

async function createFolder(token: string, parent: string, name: string): Promise<string> {
  const folder = await drive<DriveFile>(token, 'files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }),
  });
  if (!folder.id) throw new RequestError(502, 'GoogleドライブのフォルダIDを取得できません。');
  return folder.id;
}

async function ensureFolder(token: string, parent: string, name: string): Promise<string> {
  return await findFolder(token, parent, name) ?? await createFolder(token, parent, name);
}

async function findUploadedPhoto(token: string, folderId: string, photoId: string): Promise<string | null> {
  const query = new URLSearchParams({
    q: `'${folderId}' in parents and appProperties has { key='source_photo_id' and value='${photoId}' } and trashed = false`,
    fields: 'files(id)', pageSize: '100',
  });
  const result = await drive<{ files?: DriveFile[] }>(token, `files?${query}`);
  return result.files?.[0]?.id ?? null;
}

async function uploadToDrive(token: string, folderId: string, photo: Photo, blob: Blob): Promise<string> {
  const name = photo.storage_path.split('/').at(-1) || `${photo.id}.jpg`;
  const contentType = blob.type || 'image/jpeg';
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
    method: 'POST', headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': contentType, 'X-Upload-Content-Length': String(blob.size),
    },
    body: JSON.stringify({ name, parents: [folderId], mimeType: contentType, appProperties: { source_photo_id: photo.id } }),
  });
  if (!response.ok) throw new RequestError(502, `Googleドライブのアップロードを開始できません（HTTP ${response.status}）。`);
  const location = response.headers.get('Location');
  if (!location || !location.startsWith('https://www.googleapis.com/')) throw new RequestError(502, 'Googleドライブのアップロード先を確認できません。');
  const sent = await fetch(location, { method: 'PUT', headers: { 'Content-Type': contentType }, body: blob });
  if (!sent.ok) throw new RequestError(502, `写真のアップロードに失敗しました（HTTP ${sent.status}）。`);
  const result = await sent.json() as DriveFile;
  if (!result.id) throw new RequestError(502, '写真の保存IDを取得できません。');
  return result.id;
}

// 2026-12-09 通信量の削減：同じ写真の組み合わせの判定結果は使い回す（写真の原寸ダウンロードと Gemini 呼び出しを省く）。
async function photoFingerprint(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
}
// 製造年が見つからなかった結果（null）は、一時的な失敗の可能性もあるため1日だけ使い回す。
async function cachedPhotoResult(service: any, itemId: string, action: string, fingerprint: string, maxAgeMs?: number): Promise<unknown | undefined> {
  const { data, error } = await service.from('listing_photo_ai_cache').select('fingerprint,result,created_at').eq('item_id', itemId).eq('action', action).maybeSingle();
  if (error || !data || data.fingerprint !== fingerprint) return undefined;
  if (maxAgeMs !== undefined && Date.now() - Date.parse(data.created_at) > maxAgeMs) return undefined;
  return data.result;
}
async function storePhotoResult(service: any, itemId: string, action: string, fingerprint: string, result: unknown) {
  // 保存に失敗しても判定結果はそのまま返す（次回もう一度判定するだけ）。
  await service.from('listing_photo_ai_cache').upsert({ item_id: itemId, action, fingerprint, result, created_at: new Date().toISOString() }, { onConflict: 'item_id,action' }).then(() => undefined, () => undefined);
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POSTのみ利用できます。' });
  try {
    const authorization = req.headers.get('authorization') ?? '';
    if (!/^Bearer\s+\S+$/i.test(authorization)) throw new RequestError(401, 'ログインが必要です。');
    const token = authorization.replace(/^Bearer\s+/i, '');
    const { itemId, action = 'save', purpose = 'product', accessoryChoices } = await req.json().catch(() => ({}));
    if (purpose !== 'product' && purpose !== 'packing') throw new RequestError(400, '写真の種類が不正です。');
    if (!['list', 'save', 'reflect', 'manufacture-year', 'listing-analysis'].includes(action)) throw new RequestError(400, '写真の操作が不正です。');
    if (typeof itemId !== 'string' || !/^[\da-f-]{36}$/i.test(itemId)) throw new RequestError(400, '商品の指定が不正です。');
    const url = Deno.env.get('SUPABASE_URL')!;
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
    });
    const { data: auth, error: authError } = await userClient.auth.getUser(token);
    if (authError || !auth.user) throw new RequestError(401, 'ログインが無効です。');
    const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
    });
    const { data: profile, error: profileError } = await service.from('profiles').select('staff_id').eq('user_id', auth.user.id).maybeSingle();
    if (profileError || !profile) throw new RequestError(403, '担当者を確認できません。');
    const { data: staff, error: staffError } = await service.from('staff').select('role,is_active').eq('id', profile.staff_id).maybeSingle();
    if (staffError || !staff?.is_active) throw new RequestError(403, '担当者の権限がありません。');
    const { data: item, error: itemError } = await service.from('items').select('id,sku,lot_seq,deliverer_id,status,sales_channel,manufacture_year').eq('id', itemId).maybeSingle();
    if (itemError || !item || (staff.role !== 'admin' && item.deliverer_id !== profile.staff_id && !(action === 'list' && staff.role === 'purchaser'))) throw new RequestError(403, 'この商品の写真を扱う権限がありません。');
    if (action === 'manufacture-year') {
      if (purpose !== 'product' || item.status !== '商品登録前' || !/^(?:FBA|自己発送)[12]?$/.test(item.sales_channel ?? '')) {
        throw new RequestError(409, 'Amazonに出品する商品の写真で製造年を確認できます。');
      }
      if (Number.isInteger(item.manufacture_year)) return json(200, { year: item.manufacture_year });
      const apiKey = Deno.env.get('GEMINI_API_KEY');
      const model = Deno.env.get('GEMINI_PHOTO_MODEL') || Deno.env.get('GEMINI_KEYWORDS_MODEL') || 'gemini-3.5-flash-lite';
      if (!apiKey || !/^gemini-[a-z0-9.-]+$/.test(model)) throw new RequestError(503, '写真から製造年を読み取れません。');
      const { data: photos, error } = await service.from('item_photos').select('storage_path')
        .eq('item_id', itemId).eq('photo_kind', 'product').order('created_at', { ascending: false }).order('id').limit(12);
      if (error) throw new RequestError(502, '商品写真を取得できません。');
      const paths = (photos ?? []).map(photo => photo.storage_path);
      const fingerprint = await photoFingerprint({ v: 1, model, paths });
      const cached = await cachedPhotoResult(service, itemId, 'manufacture-year', fingerprint);
      const cachedYear = (cached as { year?: unknown } | undefined)?.year;
      if (Number.isInteger(cachedYear)) return json(200, { year: cachedYear, cached: true });
      if (cached !== undefined && await cachedPhotoResult(service, itemId, 'manufacture-year', fingerprint, 86400000) !== undefined) return json(200, { year: null, cached: true });
      const bucket = service.storage.from('item-photos');
      const year = await readManufactureYear(paths, async path => {
        const { data, error } = await bucket.download(path);
        return error ? null : data;
      }, apiKey, model).catch(() => { throw new RequestError(502, '写真から製造年を読み取れません。'); });
      if (paths.length) await storePhotoResult(service, itemId, 'manufacture-year', fingerprint, { year });
      return json(200, { year });
    }
    if(purpose==='packing' && action==='save' && !(/^FBA(?:[12])?$/.test(item.sales_channel??'')?item.status==='商品登録前':['自己発送','自己発送1','自己発送2','メルカリ','ヤフオク'].includes(item.sales_channel)&&item.status==='出品中')) throw new RequestError(409,'現在の販売状態では梱包写真を追加できません。');
    // Authorize the requested item first, then expose only its own lot's photos.
    const aSeries = /^(\d+)a+-/i.exec(item.sku ?? '');
    if (action === 'reflect' && (purpose !== 'product' || !aSeries || item.status !== '商品登録前')) throw new RequestError(409, '商品登録前のa系商品の商品写真で利用できます。');
    const members = await allRows<{ id: string; sku: string; is_accessory: boolean }>((from, to) => service.from('items')
      .select('id,sku,is_accessory').eq('lot_seq', item.lot_seq).order('id').range(from, to));
    const memberIds = members.map(member => member.id);
    const photos: Photo[] = [];
    for (let start = 0; start < memberIds.length; start += 100) {
      photos.push(...await allRows<Photo>((from, to) => service.from('item_photos')
        .select('id,item_id,storage_path,drive_file_id,uploaded_by,created_at,photo_kind,archived_at,thumb_path').in('item_id', memberIds.slice(start, start + 100))
        .order('created_at').order('id').range(from, to)));
    }
    // Batches of related items must share the same oldest-first addition order.
    photos.sort((a,b)=>(a.created_at??'').localeCompare(b.created_at??'')||a.id.localeCompare(b.id));
    if (action === 'reflect') {
      const sourceSerial = aSeries![1];
      const originals = members.filter(member => member.sku?.split('-')[0] === sourceSerial && !member.is_accessory);
      if (originals.length !== 1) throw new RequestError(409, `通番号${sourceSerial}の元商品を一意に確認できません。管理者に確認してください。`);
      const sourcePhotos = photos.filter(photo => photo.item_id === originals[0].id && (photo.photo_kind ?? 'product') === 'product' && photo.drive_file_id && photo.uploaded_by);
      if (!sourcePhotos.length) throw new RequestError(409, `通番号${sourceSerial}にGoogleドライブ保存済みの商品写真がありません。`);
      const ownPhotos = photos.filter(photo => photo.item_id === itemId && (photo.photo_kind ?? 'product') === 'product');
      const paths = new Set(ownPhotos.map(photo => photo.storage_path));
      const pending = sourcePhotos.filter(photo => !paths.has(`${item.sku}/reflected-${photo.id}.jpg`));
      if (!pending.length) return json(200, { sourceSerial, added: 0, total: ownPhotos.length });
      const driveToken = await googleToken();
      let added = 0;
      for (const source of pending) {
        // Read Drive, but create an independent target copy. Never share the source Drive file ID.
        const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(source.drive_file_id!)}?alt=media`, { headers: { Authorization: `Bearer ${driveToken}` } });
        if (!response.ok) throw new RequestError(502, `元商品の写真をGoogleドライブから取得できません（HTTP ${response.status}）。${added}枚反映済みです。再度「写真反映」で残りを取り込めます。`);
        const blob = await response.blob();
        if (!blob.type.startsWith('image/') || blob.size === 0 || blob.size > 20 * 1024 * 1024) throw new RequestError(502, '元商品の写真形式またはサイズを確認してください。');
        const storagePath = `${item.sku}/reflected-${source.id}.jpg`;
        const { error: uploadError } = await service.storage.from('item-photos').upload(storagePath, blob, { contentType: blob.type, upsert: true });
        if (uploadError) throw new RequestError(502, '写真の反映先へ保存できません。再度「写真反映」で取り込めます。');
        // This service-only RPC serializes duplicate registrations and rechecks source/target ownership.
        const { error: recordError } = await service.rpc('record_reflected_product_photo', { p_item_id: itemId, p_source_photo_id: source.id, p_staff_id: profile.staff_id });
        if (recordError) throw new RequestError(409, '写真を反映できません。商品状態を確認し、再度「写真反映」で取り込んでください。');
        added++;
      }
      return json(200, { sourceSerial, added, total: ownPhotos.length + added });
    }
    const selectedPhotos=photos.filter(photo=>(photo.photo_kind??'product')===purpose
      && ((purpose!=='packing' && !aSeries)||photo.item_id===itemId)
      // Reflected copies belong only to their target; do not duplicate/save them through the original lot.
      && (photo.item_id===itemId || !photo.storage_path.includes('/reflected-')));
    photos.splice(0,photos.length,...selectedPhotos);
    if (action === 'listing-analysis') {
      if (purpose!=='product'||item.status!=='商品登録前'||!/^(?:FBA[12]?|自己発送[12]?|メルカリ|ヤフオク)$/.test(item.sales_channel??'')) {
        throw new RequestError(409,'出品する商品の写真で利用できます。');
      }
      if (!Array.isArray(accessoryChoices)||accessoryChoices.length>24||
          !accessoryChoices.every(choice=>typeof choice==='string'&&choice.length>0&&choice.length<=32)) {
        throw new RequestError(400,'付属品の候補を確認してください。');
      }
      const apiKey=Deno.env.get('GEMINI_API_KEY');
      const model=Deno.env.get('GEMINI_PHOTO_MODEL')||Deno.env.get('GEMINI_KEYWORDS_MODEL')||'gemini-3.5-flash-lite';
      if (!apiKey||!/^gemini-[a-z0-9.-]+$/.test(model)) throw new RequestError(503,'商品写真の自動判定を利用できません。');
      const bucket=service.storage.from('item-photos');
      const candidates=photos.filter(photo=>photo.item_id===itemId).map(photo=>({id:photo.id,path:photo.storage_path}));
      const fingerprint=await photoFingerprint({v:1,model,candidates,accessoryChoices});
      const cached=await cachedPhotoResult(service,itemId,'listing-analysis',fingerprint);
      if (cached!==undefined) return json(200,cached);
      const analysis=await analyzeListingPhotos(candidates,async path=>{
        const {data,error}=await bucket.download(path);
        return error?null:data;
      },apiKey,model,accessoryChoices).catch(()=>{throw new RequestError(502,'商品写真を自動判定できませんでした。');});
      // 何も選べなかった結果（写真を読めなかった等）は使い回さない。
      if (candidates.length && Object.keys(analysis.roles).length) await storePhotoResult(service,itemId,'listing-analysis',fingerprint,analysis);
      return json(200,analysis);
    }
    if (action === 'list') {
      // Photos of long-sold items live only in Google Drive. If the item is active again
      // (for example a return), copy them back before listing; otherwise just point to Drive.
      const archived = photos.filter(photo => photo.archived_at);
      if (archived.length && item.status !== '販売済') {
        const driveToken = await googleToken();
        for (const photo of archived) {
          if (!photo.drive_file_id) continue;
          const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(photo.drive_file_id)}?alt=media`, { headers: { Authorization: `Bearer ${driveToken}` } });
          if (!response.ok) throw new RequestError(502, `Googleドライブに移した写真を戻せません（HTTP ${response.status}）。もう一度開いてください。`);
          const blob = await response.blob();
          const { error: uploadError } = await service.storage.from('item-photos').upload(photo.storage_path, blob, { contentType: blob.type || 'image/jpeg', cacheControl: '3600', upsert: true });
          if (uploadError) throw new RequestError(502, 'Googleドライブに移した写真を戻せません。もう一度開いてください。');
          const { error: restoreError } = await service.rpc('mark_item_photo_restored', { p_id: photo.id });
          if (restoreError) throw restoreError;
          photo.archived_at = null;
        }
      }
      const visible = photos.filter(photo => !photo.archived_at);
      const archivedCount = photos.length - visible.length;
      let driveFolderUrl: string | null = null;
      if (archivedCount) {
        const { data: folder } = await service.from('lot_photo_folders').select('drive_folder_id').eq('lot_seq', item.lot_seq).maybeSingle();
        if (typeof folder?.drive_folder_id === 'string' && /^[\w-]{10,200}$/.test(folder.drive_folder_id)) {
          driveFolderUrl = `https://drive.google.com/drive/folders/${folder.drive_folder_id}`;
        }
      }
      // Lists show the small version (thumbUrl); the full photo is fetched only when opened.
      // A photo without one gets thumbPath so the viewer's browser can add it from the image it shows.
      const urls: Array<{ id: string; url: string; canDelete: boolean; thumbUrl?: string; thumbPath?: string }> = [];
      for (let start = 0; start < visible.length; start += 100) {
        const batch = visible.slice(start, start + 100);
        const { data: signed, error } = await service.storage.from('item-photos').createSignedUrls(batch.map(photo => photo.storage_path), 10800);
        if (error) throw error;
        const withThumb = batch.filter(photo => photo.thumb_path);
        const thumbs = new Map<string, string>();
        if (withThumb.length) {
          const { data: signedThumbs } = await service.storage.from('item-photos').createSignedUrls(withThumb.map(photo => photo.thumb_path!), 10800);
          withThumb.forEach((photo, index) => { const thumb = signedThumbs?.[index]; if (thumb?.signedUrl && !thumb.error) thumbs.set(photo.id, thumb.signedUrl); });
        }
        for (let index = 0; index < batch.length; index++) {
          const photo = batch[index], url = signed?.[index]?.signedUrl;
          if (!photo || !url) throw new RequestError(502, '写真の読み込みに失敗しました。');
          const thumbUrl = thumbs.get(photo.id), thumbPath = thumbUrl ? null : thumbPathFor(photo.storage_path);
          urls.push({ id: photo.id, url, canDelete: staff.role === 'admin' || photo.uploaded_by === profile.staff_id, ...(thumbUrl ? { thumbUrl } : thumbPath ? { thumbPath } : {}) });
        }
      }
      return json(200, { photos: urls, lotSeq: item.lot_seq, archived: { count: archivedCount, driveFolderUrl } });
    }
    if (!photos.length) throw new RequestError(400, '先に商品写真を追加してください。');

    const driveToken = await googleToken();
    const root = Deno.env.get('GOOGLE_DRIVE_ROOT_FOLDER_ID') || await ensureFolder(driveToken, 'root', '納品アプリ写真');
    const { data: review, error: reviewError } = await service.from('photo_reviews').select('drive_folder_id,approved_at,rejected_at').eq('item_id', itemId).maybeSingle();
    if (reviewError) throw reviewError;
    const { data: existing, error: folderError } = await service.from('lot_photo_folders').select('drive_folder_id').eq('lot_seq', item.lot_seq).maybeSingle();
    if (folderError) throw folderError;
    if (!existing) {
      const candidate = review?.drive_folder_id || await ensureFolder(driveToken, root, String(item.lot_seq));
      const { error } = await service.from('lot_photo_folders').upsert({ lot_seq: item.lot_seq, drive_folder_id: candidate }, { onConflict: 'lot_seq', ignoreDuplicates: true });
      if (error) throw error;
    }
    const { data: shared, error: sharedError } = await service.from('lot_photo_folders').select('drive_folder_id').eq('lot_seq', item.lot_seq).single();
    if (sharedError) throw sharedError;
    const folderId = shared.drive_folder_id as string;
    const folder = await drive<DriveFile>(driveToken, `files/${encodeURIComponent(folderId)}?fields=id,name`);
    if (folder.name !== String(item.lot_seq)) await drive(driveToken, `files/${encodeURIComponent(folderId)}?fields=id`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: String(item.lot_seq) }),
    });
    let added = 0;
    for (const photo of photos as Photo[]) {
      if (photo.drive_file_id) {
        await moveToFolder(driveToken, photo.drive_file_id, folderId);
        continue;
      }
      const blobResult = await service.storage.from('item-photos').download(photo.storage_path);
      if (blobResult.error || !blobResult.data) throw new RequestError(502, '保存済みの写真を読み込めません。');
      const fileId = await findUploadedPhoto(driveToken, folderId, photo.id)
        ?? await uploadToDrive(driveToken, folderId, photo, blobResult.data);
      const { error: savedError } = await service.from('item_photos').update({ drive_file_id: fileId }).eq('id', photo.id);
      if (savedError) throw savedError;
      added++;
    }
    // Keep per-item approval and counts; only the physical folder is shared.
    for (let start = 0; purpose==='product' && start < memberIds.length; start += 100) {
      const { error } = await service.from('photo_reviews').update({ drive_folder_id: folderId }).in('item_id', memberIds.slice(start, start + 100));
      if (error) throw error;
    }
    if (purpose==='product' && (added > 0 || !review || review.rejected_at)) {
      const { error: taskError } = await service.from('photo_reviews').upsert({
        item_id: itemId, drive_folder_id: folderId, exported_photo_count: photos.filter(photo => photo.item_id === itemId).length,
        submitted_at: new Date().toISOString(), approved_at: null, approved_by: null, updated_at: new Date().toISOString(),
      });
      if (taskError) throw taskError;
    }
    if(purpose==='packing'){
      const source=photos[photos.length-1];
      const {error:noticeError}=await service.rpc('record_packing_photo_notice',{p_item_id:itemId,p_source_photo_id:source.id,p_photo_count:photos.length});
      if(noticeError)throw noticeError;
    }
    return json(200, { folderId, added, total: photos.length });
  } catch (cause) {
    const error = cause as Error;
    return json(cause instanceof RequestError ? cause.status : 500, { error: cause instanceof RequestError ? error.message : '写真のGoogleドライブ保存に失敗しました。' });
  }
}

if (import.meta.main) Deno.serve(handler);
