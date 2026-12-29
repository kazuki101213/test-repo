import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { readLineImages } from './read.ts';

// データベースだけが呼ぶ（写真の発言が保存された時と、読めなかった写真があるときの5分おき）。共有の合言葉を確かめる。
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  db: { schema: 'app' }, auth: { persistSession: false, autoRefreshToken: false },
});
const respond = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
Deno.serve(async req => {
  if (req.method !== 'POST') return respond(405, {});
  try {
    const { data: config, error } = await admin.rpc('delivery_push_config');
    if (error) throw error;
    const token = req.headers.get('x-delivery-dispatch');
    if (!token || token !== config?.delivery_push_dispatch_token) return respond(401, {});
    return respond(200, await readLineImages({ admin, token: Deno.env.get('LINE_CHANNEL_ACCESS_TOKEN'), apiKey: Deno.env.get('GEMINI_API_KEY'),
      model: Deno.env.get('GEMINI_PHOTO_MODEL') || Deno.env.get('GEMINI_KEYWORDS_MODEL') || 'gemini-3.5-flash-lite' }));
  } catch {
    console.error('line-group-images request failed'); // 写真の中身・合言葉は記録しない。
    return respond(500, {});
  }
});
