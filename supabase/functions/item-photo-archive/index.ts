// 売れてから決めた日数（app.item_photo_keep_days）を過ぎ、Googleドライブに保存済みの商品写真を、アプリの保存場所（Storage）から外す。
// 写真の行は残し、archived_at を付ける（画面の写真一覧から外れ、Googleドライブで見られる）。
// 定期実行（x-amazon-cron-token）だけで動く。dryRun では何も変えず、対象の一覧だけ返す。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

type Candidate = { id: string; item_id: string; storage_path: string; drive_file_id: string; serial: string | null; size_bytes: number | null };
type Deps = {
  candidates: (limit: number) => Promise<Candidate[]>;
  driveFile: (fileId: string) => Promise<{ exists: boolean; size: number | null }>;
  mark: (id: string) => Promise<boolean>;
  unmark: (id: string) => Promise<void>;
  remove: (path: string) => Promise<boolean>;
};

const respond = (status: number, value: unknown) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function archiveBatch(deps: Deps, limit: number, dryRun: boolean) {
  const rows = await deps.candidates(limit);
  const result = { dryRun, candidates: rows.length, archived: 0, bytes: 0, skipped: 0, failed: 0,
    serials: [] as string[], items: [] as { serial: string; photos: number; bytes: number }[] };
  const bySerial = new Map<string, { photos: number; bytes: number }>();
  for (const row of rows) {
    const serial = row.serial ?? '?';
    const entry = bySerial.get(serial) ?? { photos: 0, bytes: 0 };
    entry.photos++; entry.bytes += row.size_bytes ?? 0; bySerial.set(serial, entry);
  }
  result.items = [...bySerial].map(([serial, value]) => ({ serial, ...value }));
  result.serials = [...bySerial.keys()];
  if (dryRun) { result.bytes = result.items.reduce((sum, item) => sum + item.bytes, 0); return result; }
  for (const row of rows) {
    // Remove the only app copy only after confirming the Google Drive copy is real and complete.
    let drive: { exists: boolean; size: number | null };
    try { drive = await deps.driveFile(row.drive_file_id); } catch { result.failed++; continue; }
    if (!drive.exists || (row.size_bytes !== null && drive.size !== null && drive.size !== row.size_bytes)) { result.skipped++; continue; }
    if (!await deps.mark(row.id)) { result.skipped++; continue; }
    let removed = false;
    try { removed = await deps.remove(row.storage_path); } catch { removed = false; }
    if (!removed) { await deps.unmark(row.id).catch(() => {}); result.failed++; continue; }
    result.archived++; result.bytes += row.size_bytes ?? 0;
  }
  return result;
}

async function googleToken(): Promise<string> {
  const clientId = Deno.env.get('GOOGLE_DRIVE_CLIENT_ID'), clientSecret = Deno.env.get('GOOGLE_DRIVE_CLIENT_SECRET');
  const refreshToken = Deno.env.get('GOOGLE_DRIVE_REFRESH_TOKEN');
  if (!clientId || !clientSecret || !refreshToken) throw new Error('Googleドライブの接続設定が未完了です。');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || typeof body?.access_token !== 'string') throw new Error('Googleドライブの認証を更新できません。');
  return body.access_token;
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return respond(405, { error: 'POSTのみ利用できます。' });
  const token = req.headers.get('x-amazon-cron-token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) return respond(401, { error: '定期実行の認証が必要です。' });
  const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false }, db: { schema: 'app' },
  });
  const { data: verified, error } = await service.rpc('verify_amazon_cron_token', { p_token: token });
  if (error || verified !== true) return respond(401, { error: '定期実行の認証に失敗しました。' });
  const input = await req.json().catch(() => ({}));
  const limit = Number.isSafeInteger(input?.limit) && input.limit > 0 && input.limit <= 500 ? input.limit : 100;
  const dryRun = input?.dryRun !== false;
  try {
    let driveToken: string | null = null;
    const bucket = service.storage.from('item-photos');
    const result = await archiveBatch({
      candidates: async count => {
        const { data, error } = await service.rpc('item_photo_archive_candidates', { p_limit: count });
        if (error) throw error;
        return (data ?? []) as Candidate[];
      },
      driveFile: async fileId => {
        driveToken ??= await googleToken();
        const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,size,trashed`, {
          headers: { Authorization: `Bearer ${driveToken}` },
        });
        if (response.status === 404) return { exists: false, size: null };
        if (!response.ok) throw new Error(`Drive HTTP ${response.status}`);
        const file = await response.json();
        return { exists: !!file.id && file.trashed !== true, size: file.size == null ? null : Number(file.size) };
      },
      mark: async id => {
        const { data, error } = await service.rpc('mark_item_photo_archived', { p_id: id });
        if (error) throw error;
        return data === true;
      },
      unmark: async id => { await service.rpc('mark_item_photo_restored', { p_id: id }); },
      remove: async path => {
        const { data, error } = await bucket.remove([path]);
        if (error || !Array.isArray(data)) return false;
        // The small list version (sku/thumbs/uuid.jpg) goes too; it is made again if the photo comes back.
        const thumb = path.replace(/\/([^/]+)$/, '/thumbs/$1');
        if (thumb !== path) await bucket.remove([thumb]).catch(() => undefined);
        return true;
      },
    }, limit, dryRun);
    return respond(200, result);
  } catch (e) {
    return respond(503, { error: e instanceof Error ? e.message : '写真の整理に失敗しました。' });
  }
}

if (import.meta.main) Deno.serve(handler);
